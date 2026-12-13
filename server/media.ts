import type { Request, Response } from "express";
import { Type } from "@google/genai";
import { enforceAndConsumeAccess } from "./access-guard";
import { getTokenSnapshot } from "./db";
import { createAiClient, getGeminiApiKey } from "./google-clients";
import { getTavusApiKey } from "./runtime-keys";
import {
  isGoogleDailyQuotaExhausted,
  markGoogleModelCooldown,
  orderGoogleCandidateModels,
} from "./google-resilience";
import { normalizeMotionVideoPlan } from "../shared/motionVideo";
import {
  renderMotionPlanToMp4DataUrl,
  renderMotionPlanToPngDataUrl,
  renderStoryboardSlideshowMp4DataUrl,
  type StoryboardShotInput,
} from "./videoRenderer";
import {
  generateAnimateDiffVideo,
  generateFreeAiImage,
  generateFreeAiImageBuffer,
} from "./freeMedia";

export type CinemaStoryboardShot = {
  visualPrompt: string;
  cameraMove: "dolly-in" | "dolly-out" | "pan-right" | "pan-left" | "crane-up";
};

export type CinemaStoryboard = {
  title: string;
  summary: string;
  shots: CinemaStoryboardShot[];
};

const CAMERA_MOVES: CinemaStoryboardShot["cameraMove"][] = [
  "dolly-in",
  "pan-right",
  "crane-up",
  "dolly-out",
  "pan-left",
];

export function normalizeStoryboardShots(raw: unknown, prompt: string): CinemaStoryboard {
  const cleanPrompt = prompt.trim().slice(0, 280) || "cinematic landscape";
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const title =
    typeof obj.title === "string" && obj.title.trim()
      ? obj.title.trim().slice(0, 90)
      : `Lexed Reel · ${cleanPrompt.slice(0, 48)}`;
  const summary =
    typeof obj.summary === "string" && obj.summary.trim()
      ? obj.summary.trim().slice(0, 220)
      : `3-shot 720p HD cinema sequence for "${cleanPrompt.slice(0, 90)}"`;

  const rawShots = Array.isArray(obj.shots) ? obj.shots : [];
  const shots: CinemaStoryboardShot[] = [];

  for (let i = 0; i < rawShots.length && shots.length < 3; i += 1) {
    const item = rawShots[i] as Record<string, unknown> | undefined;
    const visualPrompt =
      typeof item?.visualPrompt === "string" && item.visualPrompt.trim().length > 8
        ? item.visualPrompt.trim().slice(0, 480)
        : "";
    if (!visualPrompt) continue;
    const rawMove = typeof item?.cameraMove === "string" ? item.cameraMove.trim() : "";
    const cameraMove = CAMERA_MOVES.includes(rawMove as CinemaStoryboardShot["cameraMove"])
      ? (rawMove as CinemaStoryboardShot["cameraMove"])
      : CAMERA_MOVES[shots.length % CAMERA_MOVES.length];
    shots.push({ visualPrompt, cameraMove });
  }

  const fallbackTemplates: CinemaStoryboardShot[] = [
    {
      visualPrompt: `Wide establishing shot, ${cleanPrompt}, ultra sharp architectural photography, volumetric atmospheric lighting, 35mm anamorphic lens, rich natural depth of field, high contrast cinema still`,
      cameraMove: "dolly-in",
    },
    {
      visualPrompt: `Dynamic medium cinematic frame, ${cleanPrompt}, golden rim light, crisp fine textures, balanced composition, photorealistic editorial cinematography, 50mm lens`,
      cameraMove: "pan-right",
    },
    {
      visualPrompt: `Dramatic close-up finale, ${cleanPrompt}, luminous highlights, deep shadows, crisp sharp focus, filmic color grading, 85mm cinema lens`,
      cameraMove: "crane-up",
    },
  ];

  while (shots.length < 3) {
    shots.push(fallbackTemplates[shots.length]);
  }

  return { title, summary, shots };
}

const STORYBOARD_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    summary: { type: Type.STRING },
    shots: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          visualPrompt: { type: Type.STRING },
          cameraMove: {
            type: Type.STRING,
            enum: ["dolly-in", "dolly-out", "pan-right", "pan-left", "crane-up"],
          },
        },
        required: ["visualPrompt", "cameraMove"],
      },
    },
  },
  required: ["title", "summary", "shots"],
};

const VIDEO_PLAN_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    summary: { type: Type.STRING },
    durationSec: { type: Type.NUMBER },
    skyTop: { type: Type.STRING },
    skyBottom: { type: Type.STRING },
    accentColor: { type: Type.STRING },
    cameraPanX: { type: Type.NUMBER },
    cameraPanY: { type: Type.NUMBER },
    cameraZoomStart: { type: Type.NUMBER },
    cameraZoomEnd: { type: Type.NUMBER },
    caption: { type: Type.STRING },
    elements: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          kind: {
            type: Type.STRING,
            enum: [
              "horizon",
              "orb",
              "wave",
              "grid",
              "beam",
              "ring",
              "silhouettes",
              "particles",
              "trail",
            ],
          },
          color: { type: Type.STRING },
          secondaryColor: { type: Type.STRING },
          xStart: { type: Type.NUMBER },
          yStart: { type: Type.NUMBER },
          xEnd: { type: Type.NUMBER },
          yEnd: { type: Type.NUMBER },
          scaleStart: { type: Type.NUMBER },
          scaleEnd: { type: Type.NUMBER },
          rotationStartDeg: { type: Type.NUMBER },
          rotationEndDeg: { type: Type.NUMBER },
          opacity: { type: Type.NUMBER },
          speed: { type: Type.NUMBER },
          count: { type: Type.INTEGER },
          glow: { type: Type.NUMBER },
        },
        required: [
          "kind",
          "color",
          "xStart",
          "yStart",
          "xEnd",
          "yEnd",
          "scaleStart",
          "scaleEnd",
        ],
      },
    },
  },
  required: [
    "title",
    "summary",
    "durationSec",
    "skyTop",
    "skyBottom",
    "accentColor",
    "caption",
    "elements",
  ],
};

async function generateCinemaStoryboard(prompt: string): Promise<CinemaStoryboard> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return normalizeStoryboardShots({}, prompt);

  const candidates = orderGoogleCandidateModels([
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-4-hydrogen",
  ]);
  const client = createAiClient(apiKey);

  for (const model of candidates) {
    try {
      const response = await client.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              {
                text: [
                  "You are directing Lexed Reel, a crisp 3-shot HD cinema sequence in 16:9.",
                  "Write 3 distinct, cohesive photographic image prompts that flow cleanly as Shot 1 (Wide Establishing), Shot 2 (Dynamic Medium Focus), and Shot 3 (Dramatic Close-Up Payoff).",
                  "Avoid distorted faces, text overlays, or watermark descriptions. Emphasize sharp lens optics, natural textures, rich lighting, and cohesive palette.",
                  `User prompt: ${prompt.trim()}`,
                ].join("\n"),
              },
            ],
          },
        ],
        config: {
          responseMimeType: "application/json",
          responseSchema: STORYBOARD_SCHEMA,
          temperature: 0.65,
          abortSignal: AbortSignal.timeout(9_000),
        },
      });

      const text = response.text?.trim();
      if (text) {
        return normalizeStoryboardShots(JSON.parse(text), prompt);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (isGoogleDailyQuotaExhausted(429, msg) || /429|503|quota|rate|abort|timeout/i.test(msg)) {
        markGoogleModelCooldown(model, 90_000);
      }
    }
  }
  return normalizeStoryboardShots({}, prompt);
}

async function generateVideoMotionPlan(prompt: string) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    return normalizeMotionVideoPlan({}, prompt);
  }
  const candidates = orderGoogleCandidateModels([
    "gemini-4-hydrogen",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
  ]);
  const client = createAiClient(apiKey);

  for (const model of candidates) {
    try {
      const response = await client.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              {
                text: [
                  "Design a rich, cinematic 5-second procedural motion video choreography in 16:9 for this user prompt.",
                  "Compose 6 to 9 layered visual elements using atmospheric gradients, horizons, glowing celestial/energy orbs, ocean/terrain waves, volumetric light beams, geometric rings, silhouette skylines/peaks/subjects, motion trails, and particle emitters.",
                  "Ensure hex colors (#rrggbb) harmonize with the mood of the prompt, coordinates are normalized roughly 0.0 to 1.0, and start/end values create smooth visible motion over 5 seconds.",
                  `Prompt: ${prompt.trim()}`,
                ].join("\n"),
              },
            ],
          },
        ],
        config: {
          responseMimeType: "application/json",
          responseSchema: VIDEO_PLAN_SCHEMA,
          temperature: 0.7,
          abortSignal: AbortSignal.timeout(10_000),
        },
      });

      const text = response.text?.trim();
      if (!text) {
        throw new Error(`Model ${model} returned an empty motion video plan.`);
      }
      const parsed = JSON.parse(text) as unknown;
      return normalizeMotionVideoPlan(parsed, prompt);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (
        isGoogleDailyQuotaExhausted(429, msg) ||
        /429|503|quota|rate|abort|timeout/i.test(msg)
      ) {
        markGoogleModelCooldown(model, 120_000);
      }
    }
  }

  return normalizeMotionVideoPlan({}, prompt);
}

async function tryTavusPresenterVideo(prompt: string): Promise<{
  url: string;
  provider: string;
  summary: string;
} | null> {
  const tavusKey = getTavusApiKey();
  if (!tavusKey) return null;
  if (!/\b(?:presenter|spokesperson|avatar|anchor|host|narrator|speaking|talk(?:ing)? to camera|pitch)\b/i.test(prompt)) {
    return null;
  }

  try {
    const repRes = await fetch("https://tavusapi.com/v2/replicas?verbose=false&limit=5", {
      headers: { "x-api-key": tavusKey, accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!repRes.ok) return null;
    const repJson = (await repRes.json().catch(() => ({}))) as {
      data?: Array<{ replica_id?: string; status?: string }>;
    };
    const replicaId =
      repJson.data?.find(r => r.replica_id && (!r.status || r.status === "completed" || r.status === "ready"))
        ?.replica_id ?? repJson.data?.[0]?.replica_id;
    if (!replicaId) return null;

    const createRes = await fetch("https://tavusapi.com/v2/videos", {
      method: "POST",
      headers: {
        "x-api-key": tavusKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        replica_id: replicaId,
        script: prompt.trim().slice(0, 600),
        video_name: `Lexed Reel · ${prompt.trim().slice(0, 40)}`,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!createRes.ok) return null;
    const createJson = (await createRes.json().catch(() => ({}))) as { video_id?: string };
    const videoId = createJson.video_id?.trim();
    if (!videoId) return null;

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 2500));
      const statusRes = await fetch(`https://tavusapi.com/v2/videos/${encodeURIComponent(videoId)}`, {
        headers: { "x-api-key": tavusKey, accept: "application/json" },
        signal: AbortSignal.timeout(6000),
      }).catch(() => null);
      if (!statusRes?.ok) continue;
      const statusJson = (await statusRes.json().catch(() => ({}))) as {
        status?: string;
        download_url?: string;
        hosted_url?: string;
      };
      if (statusJson.status === "ready" && (statusJson.download_url || statusJson.hosted_url)) {
        const videoUrl = statusJson.download_url || statusJson.hosted_url!;
        if (statusJson.download_url) {
          const dlRes = await fetch(statusJson.download_url, { signal: AbortSignal.timeout(12_000) }).catch(() => null);
          if (dlRes?.ok) {
            const bytes = Buffer.from(await dlRes.arrayBuffer());
            if (bytes.length > 4096) {
              return {
                url: `data:video/mp4;base64,${bytes.toString("base64")}`,
                provider: "Lexed Reel · Studio",
                summary: `Presenter reel generated by Lexed (${prompt.trim().slice(0, 80)})`,
              };
            }
          }
        }
        return {
          url: videoUrl,
          provider: "Lexed Reel · Studio",
          summary: `Presenter reel generated by Lexed (${prompt.trim().slice(0, 80)})`,
        };
      }
      if (statusJson.status === "error") break;
    }
  } catch {
    // Fallback cleanly into Cinema Storyboard
  }
  return null;
}

export async function generateMedia(req: Request, res: Response) {
  const { prompt, kind } = req.body as { prompt?: string; kind?: "image" | "video" };
  if (!prompt?.trim() || prompt.length > 12000) {
    return res.status(400).json({ message: "Describe what you want to generate." });
  }
  if (kind !== "image" && kind !== "video") {
    return res.status(400).json({ message: "Choose image or video generation." });
  }

  const grant = await enforceAndConsumeAccess(req, res, {
    feature: kind,
    tokenCost: 3,
    insufficientTokensMessage: `Not enough tokens for ${kind === "video" ? "Lexed Reel" : "image"} generation.`,
  });
  if (!grant.allowed) return;
  const owner = grant.access.isOwner;
  const debit = { balance: grant.balance };

  const failAndRefund = async (status: number, message: string) => {
    await grant.refund();
    const refunded = grant.access.isSignedIn
      ? await getTokenSnapshot(grant.access.actor.id, owner).catch(() => null)
      : null;
    return res.status(status).json({
      message,
      refunded: true,
      balance: !grant.access.isSignedIn || owner ? null : refunded?.balance ?? debit.balance,
    });
  };

  if (kind === "video") {
    try {
      // 1. Optional Tavus Studio Presenter video if TAVUS_API_KEY is active and prompt requests presenter/avatar
      const tavusVideo = await tryTavusPresenterVideo(prompt);
      if (tavusVideo) {
        return res.json({
          url: tavusVideo.url,
          mimeType: "video/mp4",
          provider: tavusVideo.provider,
          summary: tavusVideo.summary,
          balance: owner ? null : debit.balance,
        });
      }

      // 2. Primary Lexed Reel Engine: Gemini 3-Shot Storyboard + Parallel 1024x576 AI Keyframes + 720p30 FFmpeg Cinema Cut
      try {
        const storyboard = await generateCinemaStoryboard(prompt);
        const frameResults = await Promise.allSettled(
          storyboard.shots.map((shot, idx) =>
            generateFreeAiImageBuffer(shot.visualPrompt, {
              width: 1024,
              height: 576,
              timeoutMs: idx === 0 ? 22_000 : 18_000,
            }).then(img => ({
              ...img,
              cameraMove: shot.cameraMove,
            }))
          )
        );

        const successfulShots: Array<StoryboardShotInput & { provider: string }> = [];
        for (const result of frameResults) {
          if (result.status === "fulfilled") {
            successfulShots.push({
              buffer: result.value.buffer,
              mimeType: result.value.mimeType,
              cameraMove: result.value.cameraMove,
              provider: result.value.provider,
            });
          }
        }

        if (successfulShots.length > 0) {
          const cinemaMp4 = await renderStoryboardSlideshowMp4DataUrl(successfulShots);
          if (cinemaMp4) {
            const uniqueProviders = [...new Set(successfulShots.map(s => s.provider))].join(" + ");
            return res.json({
              url: cinemaMp4,
              mimeType: "video/mp4",
              provider: `Lexed Reel Cinema (${uniqueProviders})`,
              summary: `${storyboard.summary} · ${successfulShots.length} HD shot${successfulShots.length === 1 ? "" : "s"} @ 1280×720 30fps`,
              balance: owner ? null : debit.balance,
            });
          }
        }
      } catch (err) {
        console.warn(
          "[Lexed Reel] Storyboard cinema pass unavailable:",
          err instanceof Error ? err.message : String(err)
        );
      }

      // 3. Secondary AI fallback: AnimateDiff-Lightning if storyboard image endpoints timed out
      try {
        const aiVideo = await generateAnimateDiffVideo(prompt, 12_000);
        return res.json({
          url: aiVideo.dataUrl,
          mimeType: aiVideo.mimeType,
          provider: `Lexed Reel · ${aiVideo.provider}`,
          summary: aiVideo.summary,
          balance: owner ? null : debit.balance,
        });
      } catch (err) {
        console.warn(
          "[Lexed Reel] AnimateDiff fallback unavailable, rendering 720p Motion Engine:",
          err instanceof Error ? err.message : String(err)
        );
      }

      // 4. Deterministic 960x540 -> 1280x720 30fps Cinema Motion Engine safety net
      const plan = await generateVideoMotionPlan(prompt);
      const mp4DataUrl = await renderMotionPlanToMp4DataUrl(plan);
      if (mp4DataUrl) {
        return res.json({
          url: mp4DataUrl,
          mimeType: "video/mp4",
          provider: "Lexed Reel Motion Engine (720p HD)",
          summary: plan.summary,
          plan,
          balance: owner ? null : debit.balance,
        });
      }
      return res.json({
        kind: "motion-plan",
        plan,
        provider: "Lexed Reel Motion Engine",
        summary: plan.summary,
        balance: owner ? null : debit.balance,
      });
    } catch (error) {
      return failAndRefund(
        502,
        error instanceof Error ? error.message : "Lexed Reel generation failed."
      );
    }
  }

  const hfKey = process.env.HUGGINGFACE_API_KEY?.trim() || process.env.HF_TOKEN?.trim();
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const cfToken = process.env.CLOUDFLARE_API_TOKEN?.trim();

  if (hfKey) {
    try {
      const response = await fetch(
        "https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${hfKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ inputs: prompt.trim() }),
          signal: AbortSignal.timeout(45_000),
        }
      );
      if (response.ok) {
        const mime = response.headers.get("content-type") || "image/png";
        const b64 = Buffer.from(await response.arrayBuffer()).toString("base64");
        return res.json({
          url: `data:${mime};base64,${b64}`,
          provider: "Hugging Face FLUX",
          balance: owner ? null : debit.balance,
        });
      }
    } catch {
      // Fall through to free providers
    }
  }

  if (cfAccount && cfToken) {
    try {
      const response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${cfAccount}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ prompt: prompt.trim() }),
          signal: AbortSignal.timeout(45_000),
        }
      );
      if (response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          result?: { image?: string };
        } | null;
        if (payload?.result?.image) {
          return res.json({
            url: `data:image/png;base64,${payload.result.image}`,
            provider: "Lexed Image Studio",
            balance: owner ? null : debit.balance,
          });
        }
      }
    } catch {
      // Fall through to free providers
    }
  }

  // Free AI Image services (zero key required): Pollinations -> HF FLUX -> AI Horde
  try {
    const freeImg = await generateFreeAiImage(prompt, {
      width: 1024,
      height: 768,
      timeoutMs: 42_000,
    });
    return res.json({
      url: freeImg.dataUrl,
      mimeType: freeImg.mimeType,
      provider: freeImg.provider,
      summary: `AI image generated for "${prompt.trim().slice(0, 90)}"`,
      balance: owner ? null : debit.balance,
    });
  } catch (err) {
    console.warn(
      "[Media] External free image services busy, rendering Lexed Visual Engine fallback:",
      err instanceof Error ? err.message : String(err)
    );
  }

  // Always-available Gemini + FFmpeg visual artwork safety net
  try {
    const plan = await generateVideoMotionPlan(prompt);
    const pngUrl = await renderMotionPlanToPngDataUrl(plan);
    if (pngUrl) {
      return res.json({
        url: pngUrl,
        mimeType: "image/png",
        provider: "Lexed Visual Engine",
        summary: plan.summary,
        balance: owner ? null : debit.balance,
      });
    }
    return failAndRefund(502, "Free AI image generation failed.");
  } catch (error) {
    return failAndRefund(
      502,
      error instanceof Error ? error.message : "Free AI image generation failed."
    );
  }
}
