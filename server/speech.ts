import type { Request, Response } from "express";
import { sdk } from "./_core/sdk";

const VOICES = new Set([
  "Achernar", "Achird", "Algenib", "Algieba", "Alnilam", "Aoede", "Autonoe",
  "Callirrhoe", "Charon", "Despina", "Enceladus", "Erinome", "Fenrir", "Gacrux",
  "Iapetus", "Kore", "Laomedeia", "Leda", "Orus", "Pulcherrima", "Puck",
  "Rasalgethi", "Sadachbia", "Sadaltager", "Schedar", "Sulafat", "Umbriel",
  "Vindemiatrix", "Zephyr", "Zubenelgenubi",
]);

type InteractionContent = { type?: string; data?: string; mime_type?: string };
type TtsPayload = { steps?: Array<{ content?: InteractionContent[] }>; output_audio?: { data?: string } };

export async function synthesizeSpeech(req: Request, res: Response) {
  const user = await sdk.authenticateRequest(req).catch(() => null);
  if (!user) return res.status(401).json({ message: "Sign in to use Google voices." });

  const body = req.body as { text?: unknown; voice?: unknown };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const voice = typeof body.voice === "string" ? body.voice : "Kore";
  if (!text) return res.status(400).json({ message: "Speech text is required." });
  if (Buffer.byteLength(text, "utf8") > 4000) return res.status(413).json({ message: "Google TTS accepts up to 4,000 bytes of text per request." });
  if (!VOICES.has(voice)) return res.status(400).json({ message: "Choose a supported Google voice." });

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return res.status(503).json({ message: "Google voice playback is not configured on the server yet." });

  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        model: process.env.GEMINI_TTS_MODEL?.trim() || "gemini-3.8-flash-tts",
        input: [{
          type: "user_input",
          content: [{
            type: "text",
            text,
            annotations: [{ type: "speech_metadata", style: "warm, clear, and conversational" }],
          }],
        }],
        response_format: { type: "audio" },
        generation_config: { speech_config: [{ voice }] },
        store: false,
      }),
      signal: AbortSignal.timeout(60000),
    });
    const payload = await response.json().catch(() => ({})) as TtsPayload & { error?: { message?: string } };
    if (!response.ok) {
      console.warn(`[Google TTS] Request failed (${response.status}).`);
      return res.status(502).json({ message: payload.error?.message || `Google voice synthesis failed (${response.status}).` });
    }
    const audioData = payload.steps?.flatMap(step => step.content ?? []).find(item => typeof item.data === "string" && item.data.length > 0)?.data ?? payload.output_audio?.data;
    if (!audioData) return res.status(502).json({ message: "Google voice synthesis returned no audio." });
    const audio = Buffer.from(audioData, "base64");
    if (audio.length < 44 || audio.length > 20_000_000) return res.status(502).json({ message: "Google voice synthesis returned invalid audio." });
    return res.status(200).set({ "content-type": "audio/wav", "cache-control": "no-store", "content-length": String(audio.length) }).send(audio);
  } catch (error) {
    console.warn("[Google TTS] Request failed:", error instanceof Error ? error.message : "unknown error");
    return res.status(502).json({ message: "Google voice synthesis is temporarily unavailable." });
  }
}
