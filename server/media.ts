import type { Request, Response } from "express";
import { enforceAndConsumeAccess } from "./access-guard";
import { getTokenSnapshot } from "./db";
import {
  normalizeImageStyle,
  normalizeMediaAspectRatio,
  normalizeVideoFormat,
  type MediaPipelineStep,
} from "../shared/mediaStudio";
import { runTriadMediaPipeline } from "./triadMediaPipeline";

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
      : `Galaxe 1 · ${cleanPrompt.slice(0, 48)}`;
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

type MediaRequestBody = {
  prompt?: string;
  kind?: "image" | "video";
  aspectRatio?: string;
  format?: string;
  style?: string;
  referenceImage?: {
    mimeType?: string;
    data?: string;
  } | null;
};

function sanitizeReferenceImage(
  raw: MediaRequestBody["referenceImage"]
): { mimeType: string; data: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const mimeType = typeof raw.mimeType === "string" ? raw.mimeType.trim() : "";
  const data = typeof raw.data === "string" ? raw.data.trim() : "";
  if (!data || !/^image\/(png|jpeg|webp)$/i.test(mimeType)) return null;
  // Cap reference image payload (~8MB base64)
  if (data.length > 8_500_000) return null;
  return { mimeType, data };
}

export async function generateMedia(req: Request, res: Response) {
  const body = (req.body ?? {}) as MediaRequestBody;
  const { prompt, kind } = body;
  if (!prompt?.trim() || prompt.length > 12000) {
    return res.status(400).json({ message: "Describe what you want to generate." });
  }
  if (kind !== "image" && kind !== "video") {
    return res.status(400).json({ message: "Choose image or video generation." });
  }

  const grant = await enforceAndConsumeAccess(req, res, {
    feature: kind,
    tokenCost: 3,
    insufficientTokensMessage: `Not enough tokens for ${kind === "video" ? "Lexed Reel (Galaxe 1)" : "image"} generation.`,
  });
  if (!grant.allowed) return;
  const owner = grant.access.isOwner;
  const debit = { balance: grant.balance };

  try {
    const result = await runTriadMediaPipeline({
      prompt: prompt.trim(),
      kind,
      aspectRatio: normalizeMediaAspectRatio(body.aspectRatio, kind === "video" ? "16:9" : "4:3"),
      format: normalizeVideoFormat(body.format),
      style: normalizeImageStyle(body.style),
      referenceImage: sanitizeReferenceImage(body.referenceImage),
    });

    return res.json({
      url: result.url,
      mimeType: result.mimeType,
      provider: result.provider,
      summary: result.summary,
      aspectRatio: result.aspectRatio,
      format: result.format,
      style: result.style,
      steps: result.steps,
      plan: result.plan,
      storyboard: result.storyboard,
      balance: owner ? null : debit.balance,
    });
  } catch (error) {
    await grant.refund();
    const refunded = grant.access.isSignedIn
      ? await getTokenSnapshot(grant.access.actor.id, owner).catch(() => null)
      : null;
    return res.status(502).json({
      message:
        error instanceof Error
          ? error.message
          : `${kind === "video" ? "Galaxe 1" : "Image"} generation failed.`,
      refunded: true,
      balance: !grant.access.isSignedIn || owner ? null : refunded?.balance ?? debit.balance,
    });
  }
}

export async function streamGenerateMedia(req: Request, res: Response) {
  const body = (req.body ?? {}) as MediaRequestBody;
  const { prompt, kind } = body;
  if (!prompt?.trim() || prompt.length > 12000) {
    return res.status(400).json({ message: "Describe what you want to generate." });
  }
  if (kind !== "image" && kind !== "video") {
    return res.status(400).json({ message: "Choose image or video generation." });
  }

  const grant = await enforceAndConsumeAccess(req, res, {
    feature: kind,
    tokenCost: 3,
    insufficientTokensMessage: `Not enough tokens for ${kind === "video" ? "Lexed Reel (Galaxe 1)" : "image"} generation.`,
  });
  if (!grant.allowed) return;
  const owner = grant.access.isOwner;
  const debit = { balance: grant.balance };

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  let closed = false;
  req.on("close", () => {
    closed = true;
  });

  const sendEvent = (payload: Record<string, unknown>) => {
    if (closed || res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    const result = await runTriadMediaPipeline({
      prompt: prompt.trim(),
      kind,
      aspectRatio: normalizeMediaAspectRatio(body.aspectRatio, kind === "video" ? "16:9" : "4:3"),
      format: normalizeVideoFormat(body.format),
      style: normalizeImageStyle(body.style),
      referenceImage: sanitizeReferenceImage(body.referenceImage),
      onStep: (step: MediaPipelineStep) => {
        sendEvent({ type: "step", step });
      },
    });

    sendEvent({
      type: "complete",
      url: result.url,
      mimeType: result.mimeType,
      provider: result.provider,
      summary: result.summary,
      aspectRatio: result.aspectRatio,
      format: result.format,
      style: result.style,
      steps: result.steps,
      plan: result.plan,
      storyboard: result.storyboard,
      balance: owner ? null : debit.balance,
    });
  } catch (error) {
    await grant.refund();
    const refunded = grant.access.isSignedIn
      ? await getTokenSnapshot(grant.access.actor.id, owner).catch(() => null)
      : null;
    sendEvent({
      type: "error",
      message:
        error instanceof Error
          ? error.message
          : `${kind === "video" ? "Galaxe 1" : "Image"} generation failed.`,
      refunded: true,
      balance: !grant.access.isSignedIn || owner ? null : refunded?.balance ?? debit.balance,
    });
  } finally {
    if (!res.writableEnded) res.end();
  }
}
