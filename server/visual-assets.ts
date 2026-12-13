import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Request, Response } from "express";
import { generateFreeAiImageBuffer, isValidImageBuffer } from "./freeMedia";

export type SavedVisualAsset = {
  id: string;
  urlPath: string;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  provider: string;
  caption: string;
  prompt: string;
};

const ASSET_DIR = path.resolve(process.cwd(), ".lexed-data", "assets");
const MAX_CACHED_ASSETS = 160;
const ASSET_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const EXT_TO_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

const memoryCache = new Map<string, { buffer: Buffer; mimeType: string }>();

async function ensureAssetDir() {
  await fs.mkdir(ASSET_DIR, { recursive: true });
}

async function pruneOldAssetsIfNeeded() {
  try {
    const entries = await fs.readdir(ASSET_DIR, { withFileTypes: true });
    const files = entries.filter(e => e.isFile());
    if (files.length <= MAX_CACHED_ASSETS) return;

    const withStats = await Promise.all(
      files.map(async file => {
        const full = path.join(ASSET_DIR, file.name);
        const st = await fs.stat(full).catch(() => null);
        return { full, mtimeMs: st?.mtimeMs ?? 0 };
      })
    );
    withStats.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const excess = withStats.length - MAX_CACHED_ASSETS;
    for (let i = 0; i < excess; i += 1) {
      await fs.unlink(withStats[i].full).catch(() => undefined);
    }
  } catch {
    // non-fatal cache prune
  }
}

export async function saveVisualAssetBuffer(params: {
  buffer: Buffer;
  mimeType: string;
  provider: string;
  caption: string;
  prompt: string;
  fileName?: string;
}): Promise<SavedVisualAsset> {
  const id = `vis_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const ext = MIME_TO_EXT[params.mimeType] || ".jpg";
  const diskName = `${id}${ext}`;
  const cleanFileName = params.fileName || `assets/${id}${ext}`;

  memoryCache.set(id, { buffer: params.buffer, mimeType: params.mimeType });
  if (memoryCache.size > MAX_CACHED_ASSETS) {
    const oldest = memoryCache.keys().next().value;
    if (oldest) memoryCache.delete(oldest);
  }

  try {
    await ensureAssetDir();
    await fs.writeFile(path.join(ASSET_DIR, diskName), params.buffer);
    void pruneOldAssetsIfNeeded();
  } catch {
    // memory cache still serves the asset even if disk write fails
  }

  return {
    id,
    urlPath: `/api/media/asset/${id}`,
    fileName: cleanFileName,
    mimeType: params.mimeType,
    dataUrl: `data:${params.mimeType};base64,${params.buffer.toString("base64")}`,
    provider: params.provider,
    caption: params.caption,
    prompt: params.prompt,
  };
}

export async function serveVisualAsset(req: Request, res: Response) {
  const rawId = String(req.params.id || "").replace(/\.(?:jpg|jpeg|png|webp)$/i, "");
  if (!ASSET_ID_RE.test(rawId)) {
    return res.status(400).json({ message: "Invalid visual asset id." });
  }

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("Cache-Control", "public, max-age=604800, immutable");

  const mem = memoryCache.get(rawId);
  if (mem) {
    res.setHeader("Content-Type", mem.mimeType);
    return res.status(200).send(mem.buffer);
  }

  for (const ext of [".jpg", ".png", ".webp", ".jpeg"]) {
    const candidate = path.join(ASSET_DIR, `${rawId}${ext}`);
    try {
      const buf = await fs.readFile(candidate);
      const mimeType = EXT_TO_MIME[ext] || "image/jpeg";
      memoryCache.set(rawId, { buffer: buf, mimeType });
      res.setHeader("Content-Type", mimeType);
      return res.status(200).send(buf);
    } catch {
      // try next extension
    }
  }

  return res.status(404).json({ message: "Visual asset not found." });
}

export async function fetchBestFreeVisualBuffer(
  prompt: string,
  options?: { width?: number; height?: number; timeoutMs?: number }
): Promise<{ buffer: Buffer; mimeType: string; provider: string } | null> {
  const cleanPrompt = prompt.trim().slice(0, 500);
  if (!cleanPrompt) return null;

  const hfKey = process.env.HUGGINGFACE_API_KEY?.trim() || process.env.HF_TOKEN?.trim();
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const cfToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const timeoutMs = options?.timeoutMs ?? 12_000;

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
          body: JSON.stringify({ inputs: cleanPrompt }),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (response.ok) {
        const buffer = Buffer.from(await response.arrayBuffer());
        const check = isValidImageBuffer(buffer, 2048);
        if (check.valid) {
          return { buffer, mimeType: check.mimeType, provider: "Hugging Face FLUX" };
        }
      }
    } catch {
      // fall through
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
          body: JSON.stringify({ prompt: cleanPrompt }),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          result?: { image?: string };
        } | null;
        if (payload?.result?.image) {
          const buffer = Buffer.from(payload.result.image, "base64");
          const check = isValidImageBuffer(buffer, 2048);
          if (check.valid) {
            return { buffer, mimeType: check.mimeType, provider: "Lexed Studio" };
          }
        }
      }
    } catch {
      // fall through
    }
  }

  try {
    return await generateFreeAiImageBuffer(cleanPrompt, {
      width: options?.width ?? 1024,
      height: options?.height ?? 576,
      timeoutMs,
    });
  } catch {
    return null;
  }
}

export async function generateAndStoreVisualAsset(
  prompt: string,
  caption: string,
  options?: { width?: number; height?: number; timeoutMs?: number; fileName?: string }
): Promise<SavedVisualAsset | null> {
  const result = await fetchBestFreeVisualBuffer(prompt, options);
  if (!result) return null;
  return saveVisualAssetBuffer({
    buffer: result.buffer,
    mimeType: result.mimeType,
    provider: result.provider,
    caption,
    prompt,
    fileName: options?.fileName,
  });
}
