import type { Request, Response } from "express";
import { consumeTokens } from "./db";
import { sdk } from "./_core/sdk";

const OWNER_EMAIL = (process.env.LEXED_OWNER_EMAIL ?? "").trim().toLowerCase();
const isOwner = (email?: string | null) => Boolean(OWNER_EMAIL && email && email.toLowerCase() === OWNER_EMAIL);

export async function generateMedia(req: Request, res: Response) {
  const user = await sdk.authenticateRequest(req).catch(() => null);
  if (!user) return res.status(401).json({ message: "Sign in to generate media." });
  const { prompt, kind } = req.body as { prompt?: string; kind?: "image" | "video" };
  if (!prompt?.trim() || prompt.length > 12000) return res.status(400).json({ message: "Describe what you want to generate." });
  if (kind !== "image" && kind !== "video") return res.status(400).json({ message: "Choose image or video generation." });
  if (kind === "video") {
    return res.status(501).json({ message: "Video generation is not connected to the application server yet. The previous placeholder has been removed so Lexed will not claim a video was generated." });
  }

  const debit = await consumeTokens(user.id, 3, isOwner(user.email));
  if (!debit) return res.status(403).json({ message: "Not enough tokens for image generation." });
  const baseUrl = process.env.MANUS_API_URL?.trim();
  const apiKey = process.env.MANUS_API_KEY?.trim();
  if (!baseUrl || !apiKey) return res.status(503).json({ message: "Managed image generation is unavailable in this environment." });

  try {
    const response = await fetch(`${baseUrl}/images.v1.ImageService/GenerateImage`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        "connect-protocol-version": "1",
      },
      body: JSON.stringify({ prompt: prompt.trim() }),
    });
    const payload = await response.json().catch(() => null) as { image?: { url?: string; b64Json?: string; mimeType?: string }; error?: { message?: string } } | null;
    if (!response.ok) return res.status(502).json({ message: payload?.error?.message || `Image service returned ${response.status}.` });
    const image = payload?.image;
    const url = image?.url || (image?.b64Json ? `data:${image.mimeType || "image/png"};base64,${image.b64Json}` : undefined);
    if (!url) return res.status(502).json({ message: "Image service returned neither a hosted URL nor image data." });
    return res.json({ url, balance: isOwner(user.email) ? null : debit.balance });
  } catch (error) {
    return res.status(502).json({ message: error instanceof Error ? error.message : "Image generation failed." });
  }
}
