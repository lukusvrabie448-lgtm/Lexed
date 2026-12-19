import type { Request, Response } from "express";
import { sdk } from "./_core/sdk";
import { createLiveAiClient, createTtsAiClient } from "./google-clients";
import { getGeminiKeyPool, getGroqApiKey, getGroqKeyPool, getTavusApiKey, markGeminiApiKeyInvalid } from "./runtime-keys";
import { getUserSettings, listUserMemories, saveAudioRecording } from "./db";
import { LEXED_CORE_VOICES, resolveVoiceProfile } from "../shared/voices";
import { LEXED_CREATOR_IDENTITY_PROMPT } from "../shared/creatorIdentity";

export type VoiceProviderId = "groq" | "tavus" | "google";

export type GoogleVoiceItem = {
  id: string;
  name: string;
  group: "Female" | "Male" | "Neutral";
  tone: string;
  description: string;
  languageCode: string;
  provider?: VoiceProviderId;
};

export type VoiceTonePreset = {
  id: string;
  label: string;
  promptHint: string;
  orpheusTag: string;
};

export const VOICE_TONE_PRESETS: VoiceTonePreset[] = [
  { id: "Warm", label: "Warm", promptHint: "warm, expressive, empathetic, natural", orpheusTag: "[warm]" },
  { id: "Conversational", label: "Conversational", promptHint: "friendly, relaxed, conversational", orpheusTag: "" },
  { id: "Studio", label: "Studio", promptHint: "crisp, articulate, studio broadcast", orpheusTag: "[clear]" },
  { id: "Calm", label: "Calm", promptHint: "calm, soothing, measured pace", orpheusTag: "[soft]" },
  { id: "Energetic", label: "Energetic", promptHint: "upbeat, cheerful, lively", orpheusTag: "[cheerful]" },
  { id: "Executive", label: "Executive", promptHint: "confident, concise, executive briefing", orpheusTag: "" },
];

export const GROQ_ORPHEUS_VOICES: GoogleVoiceItem[] = LEXED_CORE_VOICES.map(voice => ({
  id: voice.id,
  name: voice.name,
  group: voice.group,
  tone: voice.tone,
  description: voice.description,
  languageCode: voice.languageCode,
  provider: "groq" as const,
}));

const GROQ_VOICE_IDS = new Set(["troy", "diana", "autumn", "hannah", "austin", "daniel"]);
const TAVUS_LIVE_ALIASES = ["Vesper", "Solace"];
const TAVUS_VOICE_ALIASES = ["Sora", "Caelum"];

type RawGoogleVoice = {
  id?: string;
  display_name?: string;
  gender?: string;
  language_code?: string;
  accent?: string;
  persona?: string;
  pitch?: string;
  description?: string;
};

export function isValidVoiceId(voice: unknown): voice is string {
  return typeof voice === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(voice.trim());
}

export function resolveVoiceTonePreset(tone?: string | null): VoiceTonePreset {
  const cleaned = (tone ?? "").trim().toLowerCase();
  return (
    VOICE_TONE_PRESETS.find(item => item.id.toLowerCase() === cleaned) ??
    VOICE_TONE_PRESETS[0]
  );
}

export function formatOrpheusTextWithTone(text: string, tone?: string | null): string {
  const cleaned = text.trim().slice(0, 3900);
  const preset = resolveVoiceTonePreset(tone);
  if (!preset.orpheusTag) return cleaned;
  return `${preset.orpheusTag} ${cleaned}`.slice(0, 3950);
}

export function normalizeGoogleVoices(rawVoices: RawGoogleVoice[] = []): GoogleVoiceItem[] {
  const seen = new Set<string>();
  const normalized: GoogleVoiceItem[] = [];

  for (const voice of rawVoices) {
    const id = typeof voice.id === "string" ? voice.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const genderLower = (voice.gender ?? "").toLowerCase();
    const group: GoogleVoiceItem["group"] =
      genderLower === "female"
        ? "Female"
        : genderLower === "male"
          ? "Male"
          : "Neutral";

    const name = (voice.display_name || id).trim();
    const toneParts = [voice.pitch, voice.persona || voice.accent]
      .map(part => (typeof part === "string" ? part.trim() : ""))
      .filter(Boolean);
    const tone = toneParts.join(" · ") || group;

    normalized.push({
      id,
      name,
      group,
      tone,
      description: typeof voice.description === "string" ? voice.description.trim() : "",
      languageCode: typeof voice.language_code === "string" ? voice.language_code.trim() : "en-US",
      provider: "google",
    });
  }

  return normalized;
}

type TavusReplica = {
  replica_id?: string;
  replica_name?: string;
  status?: string;
  thumbnail_video_url?: string;
};

type TavusVoice = {
  voice_id?: string;
  voice_name?: string;
  language?: string;
};

async function fetchTavusCatalog(tavusKey: string): Promise<{ voices: GoogleVoiceItem[]; replicas: Array<{ id: string; name: string }> }> {
  const voices: GoogleVoiceItem[] = [];
  const replicas: Array<{ id: string; name: string }> = [];
  try {
    const [repRes, voiceRes] = await Promise.all([
      fetch("https://tavusapi.com/v2/replicas?verbose=false&limit=6", {
        headers: { "x-api-key": tavusKey, accept: "application/json" },
        signal: AbortSignal.timeout(7000),
      }).catch(() => null),
      fetch("https://tavusapi.com/v2/voices?limit=6", {
        headers: { "x-api-key": tavusKey, accept: "application/json" },
        signal: AbortSignal.timeout(7000),
      }).catch(() => null),
    ]);

    if (repRes?.ok) {
      const repJson = (await repRes.json().catch(() => ({}))) as { data?: TavusReplica[] };
      let idx = 0;
      for (const item of repJson.data ?? []) {
        const id = typeof item.replica_id === "string" ? item.replica_id.trim() : "";
        if (!id) continue;
        if (item.status && item.status !== "completed" && item.status !== "ready") continue;
        const customName = TAVUS_LIVE_ALIASES[idx] ?? `Aura ${idx + 1}`;
        replicas.push({ id, name: customName });
        voices.push({
          id: `tavus-replica-${id}`,
          name: customName,
          group: "Neutral",
          tone: "Live Avatar",
          description: "Interactive live video & voice persona",
          languageCode: "en-US",
          provider: "tavus",
        });
        idx += 1;
        if (idx >= 2) break;
      }
    }

    if (voiceRes?.ok) {
      const voiceJson = (await voiceRes.json().catch(() => ({}))) as { data?: TavusVoice[] };
      let idx = 0;
      for (const item of voiceJson.data ?? []) {
        const id = typeof item.voice_id === "string" ? item.voice_id.trim() : "";
        if (!id) continue;
        const customName = TAVUS_VOICE_ALIASES[idx] ?? `Eon ${idx + 1}`;
        voices.push({
          id: `tavus-${id}`,
          name: customName,
          group: "Neutral",
          tone: "Cinema Studio",
          description: "Conversational studio voice",
          languageCode: typeof item.language === "string" ? item.language : "en-US",
          provider: "tavus",
        });
        idx += 1;
        if (idx >= 2) break;
      }
    }
  } catch {
    // Non-fatal: fallback catalog remains available
  }
  return { voices, replicas };
}

const CURATED_GEMINI_VOICES: GoogleVoiceItem[] = [
  { id: "Kore", name: "Aria", group: "Female", tone: "Balanced · Crisp", description: "Curated studio voice", languageCode: "en-US", provider: "google" },
  { id: "Puck", name: "Kairo", group: "Male", tone: "Bright · Natural", description: "Curated studio voice", languageCode: "en-US", provider: "google" },
];

export async function listVoices(req: Request, res: Response) {
  await sdk.resolveActor(req);

  const geminiPool = getGeminiKeyPool();
  const groqKey = getGroqApiKey();
  const tavusKey = getTavusApiKey();

  let googleVoices: GoogleVoiceItem[] = [];
  for (const geminiKey of geminiPool) {
    try {
      const response = await createLiveAiClient(geminiKey).voices.list({
        type: ["prebuilt"],
        page_size: 20,
      });
      const fetched = normalizeGoogleVoices((response.voices ?? []) as RawGoogleVoice[]);
      googleVoices = fetched
        .filter(v => {
          const lower = v.id.toLowerCase();
          return lower === "kore" || lower === "puck";
        })
        .map(v => ({
          ...v,
          name: v.id.toLowerCase() === "kore" ? "Aria" : "Kairo",
        }));
      if (googleVoices.length === 0 && fetched.length > 0) {
        googleVoices = fetched.slice(0, 2).map((v, idx) => ({
          ...v,
          name: idx === 0 ? "Aria" : "Kairo",
        }));
      }
      if (googleVoices.length > 0) break;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Could not load voices from Google.";
      if (/api[_ ]?key[_ ]?not[_ ]?valid|api_key_invalid/i.test(detail)) {
        markGeminiApiKeyInvalid(geminiKey);
        continue;
      }
      if (process.env.NODE_ENV !== "test") {
        console.warn("[Google Voices] Request failed:", detail);
      }
    }
  }
  if (googleVoices.length === 0 && geminiPool.length > 0) {
    googleVoices = CURATED_GEMINI_VOICES;
  }

  const tavusCatalog = tavusKey ? await fetchTavusCatalog(tavusKey) : { voices: [], replicas: [] };

  const curatedTavus = tavusCatalog.voices.length > 0
    ? tavusCatalog.voices
    : [
        {
          id: "tavus-replica-default",
          name: "Vesper",
          group: "Neutral" as const,
          tone: "Live Avatar",
          description: "Live video avatar persona",
          languageCode: "en-US",
          provider: "tavus" as const,
        },
      ];

  const coreIds = new Set(GROQ_ORPHEUS_VOICES.map(v => v.id));
  const voices: GoogleVoiceItem[] = [
    ...GROQ_ORPHEUS_VOICES,
    ...curatedTavus.filter(v => !coreIds.has(v.id)).slice(0, 1),
    ...(googleVoices.length ? googleVoices.slice(0, 1) : CURATED_GEMINI_VOICES.slice(0, 1)),
  ];

  return res.status(200).json({
    voices,
    total: voices.length,
    tones: VOICE_TONE_PRESETS.map(t => ({ id: t.id, label: t.label, hint: t.promptHint })),
    providers: {
      groq: Boolean(groqKey),
      tavus: Boolean(tavusKey),
      google: geminiPool.length > 0,
    },
    tavusReplicas: tavusCatalog.replicas,
    source: groqKey ? "groq+google" : "google",
  });
}

async function synthesizeWithGroqOrpheus(
  text: string,
  voice: string,
  tone: string
): Promise<{ audio: Buffer | null; error?: string }> {
  const groqPool = getGroqKeyPool();
  if (!groqPool.length) return { audio: null, error: "GROQ_API_KEY is not configured." };
  const profile = resolveVoiceProfile(voice);
  const lower = (profile?.id || voice).toLowerCase();
  const orpheusVoice = GROQ_VOICE_IDS.has(lower)
    ? lower
    : lower === "kore" || lower.startsWith("tavus-")
      ? "diana"
      : "troy";
  const taggedInput = formatOrpheusTextWithTone(text, tone || profile?.toneStyle);
  const plainInput = text.trim().slice(0, 3900);
  const inputVariants = taggedInput !== plainInput ? [taggedInput, plainInput] : [plainInput];
  let lastError = "";

  for (const apiKey of groqPool) {
    for (const input of inputVariants) {
      try {
        const response = await fetch("https://api.groq.com/openai/v1/audio/speech", {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "canopylabs/orpheus-v1-english",
            input,
            voice: orpheusVoice,
            response_format: "wav",
          }),
          signal: AbortSignal.timeout(25000),
        });
        if (!response.ok) {
          const errPayload = (await response.json().catch(() => ({}))) as { error?: { message?: string; code?: string } };
          lastError = errPayload?.error?.message || `Groq Orpheus failed (${response.status})`;
          if (response.status === 400 && input !== plainInput) {
            continue;
          }
          break;
        }
        const arr = await response.arrayBuffer();
        const buf = Buffer.from(arr);
        if (buf.length >= 44 && buf.length <= 20_000_000) {
          return { audio: buf };
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : "Groq Orpheus network error";
      }
    }
  }
  if (lastError && process.env.NODE_ENV !== "test") {
    console.warn("[Groq Orpheus TTS] Failed:", lastError);
  }
  return { audio: null, error: lastError };
}

export async function synthesizeSpeech(req: Request, res: Response) {
  const actor = await sdk.authenticateRequest(req).catch(() => null);
  if (!actor) {
    return res.status(401).json({
      code: "SIGN_IN_REQUIRED",
      message: "Sign in to use Lexed Voiceover.",
    });
  }

  const body = req.body as {
    text?: unknown;
    voice?: unknown;
    tone?: unknown;
    provider?: unknown;
    title?: unknown;
  };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const voice = typeof body.voice === "string" && body.voice.trim() ? body.voice.trim() : "troy";
  const profile = resolveVoiceProfile(voice);
  const tone =
    typeof body.tone === "string" && body.tone.trim()
      ? body.tone.trim()
      : profile?.toneStyle || "Warm";
  const requestedProvider = typeof body.provider === "string" ? body.provider.trim().toLowerCase() : "auto";

  if (!text) return res.status(400).json({ message: "Speech text is required." });
  if (Buffer.byteLength(text, "utf8") > 4000) {
    return res.status(413).json({ message: "TTS accepts up to 4,000 bytes of text per request." });
  }
  if (!isValidVoiceId(voice)) {
    return res.status(400).json({ message: "Choose a supported voice." });
  }

  const preset = resolveVoiceTonePreset(tone);
  let groqError = "";
  if (requestedProvider !== "google") {
    const groqAttempt = await synthesizeWithGroqOrpheus(text, voice, preset.id);
    if (groqAttempt.audio) {
      await saveAudioRecording({
        userId: actor.id,
        title: typeof body.title === "string" && body.title.trim() ? body.title : `Live speech (${preset.id})`,
        voiceId: voice,
        provider: "Lexed Voice",
        tone: preset.id,
        transcriptPreview: text,
      }).catch(() => undefined);

      return res
        .status(200)
        .set({
          "content-type": "audio/wav",
          "cache-control": "no-store",
          "x-tts-provider": "groq",
          "content-length": String(groqAttempt.audio.length),
        })
        .send(groqAttempt.audio);
    }
    groqError = groqAttempt.error ?? "";
  }

  const geminiPool = getGeminiKeyPool();
  const googleVoice =
    profile?.geminiPrebuiltName ||
    (GROQ_VOICE_IDS.has(voice.toLowerCase()) || voice.startsWith("tavus-") ? "Orus" : voice);
  const speechStyleHint = profile
    ? `${preset.promptHint}, ${profile.promptHint}`
    : preset.promptHint;
  const ttsModels = [
    ...new Set([
      process.env.GEMINI_TTS_MODEL?.trim() || "gemini-2.5-flash-preview-tts",
      "gemini-3.8-flash-lite-tts",
    ]),
  ];
  let lastGoogleError = "";

  for (const apiKey of geminiPool) {
    for (const ttsModel of ttsModels) {
      try {
        const response = await createTtsAiClient(apiKey).models.generateContent({
          model: ttsModel,
          contents: [
            {
              role: "user",
              parts: [
                {
                  text,
                  speechMetadata: {
                    style: speechStyleHint,
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: googleVoice,
                },
              },
            },
          },
        });

        const parts = response.candidates?.[0]?.content?.parts ?? [];
        const audioData = parts.find(part => typeof part.inlineData?.data === "string" && part.inlineData.data.length > 0)?.inlineData?.data;
        if (!audioData) {
          lastGoogleError = "Voice synthesis returned no audio.";
          continue;
        }

        const audio = Buffer.from(audioData, "base64");
        if (audio.length < 44 || audio.length > 20_000_000) {
          lastGoogleError = "Voice synthesis returned invalid audio.";
          continue;
        }

        await saveAudioRecording({
          userId: actor.id,
          title: typeof body.title === "string" && body.title.trim() ? body.title : `Live speech (${preset.id})`,
          voiceId: googleVoice,
          provider: "Lexed Studio Voice",
          tone: preset.id,
          transcriptPreview: text,
        }).catch(() => undefined);

        return res
          .status(200)
          .set({
            "content-type": "audio/wav",
            "cache-control": "no-store",
            "x-tts-provider": "google",
            "content-length": String(audio.length),
          })
          .send(audio);
      } catch (error) {
        const detail = error instanceof Error ? error.message : "unknown error";
        lastGoogleError = detail;
        if (/api[_ ]?key[_ ]?not[_ ]?valid|api_key_invalid/i.test(detail)) {
          markGeminiApiKeyInvalid(apiKey);
          break;
        }
      }
    }
  }

  if (requestedProvider === "google" && getGroqKeyPool().length > 0) {
    const groqRetry = await synthesizeWithGroqOrpheus(text, voice, preset.id);
    if (groqRetry.audio) {
      return res
        .status(200)
        .set({
          "content-type": "audio/wav",
          "cache-control": "no-store",
          "x-tts-provider": "groq",
          "content-length": String(groqRetry.audio.length),
        })
        .send(groqRetry.audio);
    }
  }

  return res.status(502).json({
    message: [groqError, lastGoogleError].filter(Boolean).join(" · ") || "Voice playback requires an active voice engine key.",
  });
}

export async function transcribeSpeech(req: Request, res: Response) {
  const actor = await sdk.authenticateRequest(req).catch(() => null);
  if (!actor) {
    return res.status(401).json({
      code: "SIGN_IN_REQUIRED",
      message: "Sign in to use Lexed Voice input.",
    });
  }
  const groqKey = getGroqApiKey();
  if (!groqKey) {
    return res.status(503).json({ message: "Live voice transcription requires speech engine configuration on the server." });
  }

  const body = req.body as { audioBase64?: unknown; mimeType?: unknown };
  const audioBase64 = typeof body.audioBase64 === "string" ? body.audioBase64.trim() : "";
  const mimeType = typeof body.mimeType === "string" && body.mimeType.trim() ? body.mimeType.trim() : "audio/webm";
  if (!audioBase64) return res.status(400).json({ message: "Audio data is required." });

  const cleanBase64 = audioBase64.replace(/^data:[^;]+;base64,/, "");
  const audioBuffer = Buffer.from(cleanBase64, "base64");
  if (audioBuffer.length < 200 || audioBuffer.length > 15_000_000) {
    return res.status(400).json({ message: "Audio recording must be between 200 bytes and 15 MB." });
  }

  try {
    const ext = mimeType.includes("wav") ? "wav" : mimeType.includes("mp4") ? "m4a" : mimeType.includes("ogg") ? "ogg" : "webm";
    const form = new FormData();
    form.append("file", new Blob([audioBuffer], { type: mimeType }), `voice.${ext}`);
    form.append("model", "whisper-large-v3-turbo");
    form.append("response_format", "json");

    const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${groqKey}`,
      },
      body: form,
      signal: AbortSignal.timeout(25000),
    });
    const payload = (await response.json().catch(() => ({}))) as { text?: string; error?: { message?: string } };
    if (!response.ok) {
      return res.status(502).json({ message: payload?.error?.message || `Voice transcription failed (${response.status}).` });
    }
    return res.status(200).json({ text: (payload.text ?? "").trim(), provider: "lexed-voice" });
  } catch (error) {
    return res.status(502).json({ message: error instanceof Error ? error.message : "Audio transcription failed." });
  }
}

export async function createTavusLiveSession(req: Request, res: Response) {
  const actor = await sdk.authenticateRequest(req).catch(() => null);
  if (!actor) {
    return res.status(401).json({
      code: "SIGN_IN_REQUIRED",
      message: "Sign in to use Lexed Live voice and video.",
    });
  }
  const tavusKey = getTavusApiKey();
  if (!tavusKey) {
    return res.status(503).json({ message: "Lexed Live Avatar requires a live video key configured on the server." });
  }

  const body = req.body as {
    replicaId?: unknown;
    tone?: unknown;
    chatTopic?: unknown;
    recentSummary?: unknown;
  };
  const preset = resolveVoiceTonePreset(typeof body.tone === "string" ? body.tone : "Warm");
  const settings = await getUserSettings(actor.id);
  const memories = settings.memoryEnabled ? await listUserMemories(actor.id) : [];
  const customRules =
    settings.enableCustomization && settings.instructionsEnabled
      ? settings.instructions.filter(item => item.enabled && item.rule.trim())
      : [];

  let replicaId = typeof body.replicaId === "string" ? body.replicaId.trim().replace(/^tavus-replica-/, "") : "";
  let replicaName = "Vesper · CineLive";
  if (!replicaId) {
    const catalog = await fetchTavusCatalog(tavusKey);
    if (catalog.replicas.length > 0) {
      replicaId = catalog.replicas[0].id;
      replicaName = catalog.replicas[0].name;
    } else {
      replicaId = "rfe12d8b9597";
    }
  }

  const systemPrompt = [
    "You are Lexed Live, an intelligent, natural conversational voice and video companion.",
    LEXED_CREATOR_IDENTITY_PROMPT,
    `Voice & delivery tone: ${preset.id} (${preset.promptHint}).`,
    settings.enableCustomization ? `Base personality style: ${settings.baseStyle}.` : "",
    settings.enableCustomization && settings.nickname.trim() ? `User nickname: ${settings.nickname.trim()}` : "",
    settings.enableCustomization && settings.aboutYou.trim() ? `About user: ${settings.aboutYou.trim()}` : "",
    settings.enableCustomization && settings.customInstructionsText.trim()
      ? `Custom user instructions: ${settings.customInstructionsText.trim()}`
      : "",
    "You have access to the user's persistent Chat Memory and current thread context. Reference memories naturally when relevant, AND you are completely free to go off-topic, explore tangents, switch subjects, or brainstorm freely whenever the user wants.",
    customRules.length ? `User Custom Rules:\n${customRules.map(r => `- ${r.rule}`).join("\n")}` : "",
    memories.length ? `User Chat Memory:\n${memories.map(m => `- ${m.content}`).join("\n")}` : "",
    typeof body.chatTopic === "string" && body.chatTopic.trim() ? `Active chat context: ${body.chatTopic.trim().slice(0, 200)}` : "",
    typeof body.recentSummary === "string" && body.recentSummary.trim() ? `Recent turns:\n${body.recentSummary.trim().slice(0, 1200)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const personaRes = await fetch("https://tavusapi.com/v2/personas", {
      method: "POST",
      headers: {
        "x-api-key": tavusKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        persona_name: `Lexed Live (${preset.id})`,
        system_prompt: systemPrompt.slice(0, 8000),
      }),
      signal: AbortSignal.timeout(12000),
    });
    const personaPayload = (await personaRes.json().catch(() => ({}))) as { persona_id?: string; message?: string };
    if (!personaRes.ok || !personaPayload.persona_id) {
      return res.status(502).json({
        message: personaPayload.message || `Live persona setup failed (${personaRes.status}).`,
      });
    }

    const convRes = await fetch("https://tavusapi.com/v2/conversations", {
      method: "POST",
      headers: {
        "x-api-key": tavusKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        replica_id: replicaId,
        persona_id: personaPayload.persona_id,
        conversation_name: `Lexed Live · ${preset.id}`,
        properties: {
          max_call_duration: 900,
          enable_recording: false,
        },
      }),
      signal: AbortSignal.timeout(12000),
    });
    const convPayload = (await convRes.json().catch(() => ({}))) as {
      conversation_id?: string;
      conversation_url?: string;
      status?: string;
      message?: string;
    };
    if (!convRes.ok || !convPayload.conversation_url) {
      return res.status(502).json({
        message: convPayload.message || `Live avatar session failed (${convRes.status}).`,
      });
    }

    return res.status(200).json({
      conversationId: convPayload.conversation_id ?? "",
      conversationUrl: convPayload.conversation_url,
      replicaId,
      replicaName,
      tone: preset.id,
      status: convPayload.status ?? "active",
    });
  } catch (error) {
    return res.status(502).json({
      message: error instanceof Error ? error.message : "Could not open Lexed Live session.",
    });
  }
}

export async function endTavusLiveSession(req: Request, res: Response) {
  await sdk.resolveActor(req);
  const tavusKey = getTavusApiKey();
  const body = req.body as { conversationId?: unknown };
  const conversationId = typeof body.conversationId === "string" ? body.conversationId.trim() : "";
  if (!tavusKey || !conversationId || !/^[a-zA-Z0-9_-]{4,80}$/.test(conversationId)) {
    return res.status(200).json({ ended: false });
  }
  try {
    await fetch(`https://tavusapi.com/v2/conversations/${encodeURIComponent(conversationId)}/end`, {
      method: "POST",
      headers: { "x-api-key": tavusKey },
      signal: AbortSignal.timeout(8000),
    });
    return res.status(200).json({ ended: true });
  } catch {
    return res.status(200).json({ ended: false });
  }
}
