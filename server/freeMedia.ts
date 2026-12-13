export type FreeImageResult = {
  dataUrl: string;
  mimeType: string;
  provider: string;
};

export type FreeVideoResult = {
  dataUrl: string;
  mimeType: "video/mp4";
  provider: string;
  summary: string;
};

const ANIMATEDIFF_SPACE = "https://bytedance-animatediff-lightning.hf.space";
const FLUX_SPACES = [
  "https://black-forest-labs-flux-1-schnell.hf.space",
  "https://evalstate-flux1-schnell.hf.space",
];
const POLLINATIONS_IMAGE_BASE = "https://image.pollinations.ai/prompt";
const AI_HORDE_API = "https://aihorde.net/api/v2";
const AI_HORDE_ANON_KEY = "0000000000";
const AI_HORDE_CLIENT_AGENT = "Lexed:1.0:lexed";
const DEFAULT_HORDE_MODELS = [
  "ICBINP - I Can't Believe It's Not Photography",
  "Deliberate",
  "DreamShaper",
  "Rev Animated",
  "AbsoluteReality",
];

export type AiHordeModelEntry = {
  name?: string;
  count?: number;
  eta?: number;
  type?: string;
};

export function selectAnimateDiffParams(prompt: string): {
  base: "ToonYou" | "epiCRealism";
  motion: string;
  steps: number;
} {
  const lower = prompt.toLowerCase();
  const isAnime =
    /\b(?:anime|manga|cartoon|chibi|ghibli|2d|cel[- ]?shaded|illustrated|illustration|comic|pixel art)\b/.test(
      lower
    );
  const base = isAnime ? "ToonYou" : "epiCRealism";

  let motion = "";
  if (/\b(?:zoom in|close[- ]?up|push in|approach)\b/.test(lower)) {
    motion = "guoyww/animatediff-motion-lora-zoom-in";
  } else if (/\b(?:zoom out|pull back|wide shot|reveal)\b/.test(lower)) {
    motion = "guoyww/animatediff-motion-lora-zoom-out";
  } else if (/\b(?:pan left|slide left|track left)\b/.test(lower)) {
    motion = "guoyww/animatediff-motion-lora-pan-left";
  } else if (/\b(?:pan right|slide right|track right|sweep)\b/.test(lower)) {
    motion = "guoyww/animatediff-motion-lora-pan-right";
  } else if (/\b(?:tilt up|look up|skyward|ascend|rising)\b/.test(lower)) {
    motion = "guoyww/animatediff-motion-lora-tilt-up";
  } else if (/\b(?:tilt down|look down|descend)\b/.test(lower)) {
    motion = "guoyww/animatediff-motion-lora-tilt-down";
  }

  return { base, motion, steps: 4 };
}

export function isValidImageBuffer(
  buf: Uint8Array,
  minBytes = 2048
): { valid: boolean; mimeType: string } {
  if (buf.length < minBytes) return { valid: false, mimeType: "" };
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { valid: true, mimeType: "image/jpeg" };
  }
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { valid: true, mimeType: "image/png" };
  }
  // WEBP (RIFF....WEBP)
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { valid: true, mimeType: "image/webp" };
  }
  return { valid: false, mimeType: "" };
}

export function isValidMp4Buffer(buf: Uint8Array): boolean {
  if (buf.length < 4096) return false;
  // ISO Base Media File Format: bytes 4..7 == 'ftyp'
  return buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70;
}

export function filterSafeFastHordeModels(models: AiHordeModelEntry[]): string[] {
  const blocked =
    /\b(?:nsfw|pony|furry|hentai|ntr|noob|inpainting|flux|lightning|turbo|xl|anima|abyss)\b/i;
  const candidates = models
    .filter(
      m =>
        typeof m.name === "string" &&
        m.name.trim().length > 0 &&
        (m.count ?? 0) >= 2 &&
        typeof m.eta === "number" &&
        m.eta > 0 &&
        m.eta <= 90 &&
        !blocked.test(m.name)
    )
    .sort((a, b) => (a.eta ?? 999) - (b.eta ?? 999))
    .slice(0, 4)
    .map(m => m.name!.trim());
  return candidates.length > 0 ? candidates : [...DEFAULT_HORDE_MODELS];
}

export function parseGradioImageSsePayload(sseText: string): {
  path?: string;
  url?: string;
  error?: string;
} {
  const lines = sseText.split(/\r?\n/);
  let currentEvent = "";
  for (const line of lines) {
    if (line.startsWith("event:")) {
      currentEvent = line.slice(6).trim();
      continue;
    }
    if (!line.startsWith("data:")) continue;
    const rawData = line.slice(5).trim();
    if (currentEvent === "error") {
      return { error: rawData && rawData !== "null" ? rawData : "Gradio worker quota exhausted." };
    }
    if (currentEvent === "complete" || !currentEvent) {
      try {
        const parsed = JSON.parse(rawData) as unknown;
        if (Array.isArray(parsed) && parsed[0] && typeof parsed[0] === "object") {
          const entry = parsed[0] as Record<string, any>;
          const img = entry.image && typeof entry.image === "object" ? entry.image : entry;
          const path = typeof img.path === "string" ? img.path : undefined;
          const url = typeof img.url === "string" ? img.url : undefined;
          if (path || url) return { path, url };
        }
      } catch {
        // continue scanning
      }
    }
  }
  return { error: "Gradio stream finished without an image payload." };
}

export function parseGradioVideoSsePayload(sseText: string): {
  path?: string;
  url?: string;
  error?: string;
} {
  const lines = sseText.split(/\r?\n/);
  let currentEvent = "";
  for (const line of lines) {
    if (line.startsWith("event:")) {
      currentEvent = line.slice(6).trim();
      continue;
    }
    if (!line.startsWith("data:")) continue;
    const rawData = line.slice(5).trim();
    if (currentEvent === "error") {
      return {
        error: rawData && rawData !== "null" ? rawData : "Gradio video worker quota exhausted.",
      };
    }
    if (currentEvent === "complete" || !currentEvent) {
      try {
        const parsed = JSON.parse(rawData) as unknown;
        if (Array.isArray(parsed) && parsed[0] && typeof parsed[0] === "object") {
          const entry = parsed[0] as Record<string, any>;
          const vid = entry.video && typeof entry.video === "object" ? entry.video : entry;
          const path = typeof vid.path === "string" ? vid.path : undefined;
          const url = typeof vid.url === "string" ? vid.url : undefined;
          if (path || url) return { path, url };
        }
      } catch {
        // continue scanning
      }
    }
  }
  return { error: "Gradio stream finished without a video payload." };
}

async function sleep(ms: number) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

export async function generateHuggingFaceFluxImageBuffer(
  prompt: string,
  options?: { width?: number; height?: number; timeoutMs?: number }
): Promise<{ buffer: Buffer; mimeType: string; provider: string }> {
  const width = options?.width ?? 768;
  const height = options?.height ?? 512;
  const timeoutMs = options?.timeoutMs ?? 10_000;
  const cleanPrompt = prompt.trim().slice(0, 500);
  let lastErr = "Hugging Face FLUX spaces unavailable.";

  for (const spaceBase of FLUX_SPACES) {
    try {
      const submitRes = await fetch(`${spaceBase}/gradio_api/call/infer`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "Mozilla/5.0 Lexed/1.0",
        },
        body: JSON.stringify({ data: [cleanPrompt, 0, true, width, height, 4] }),
        signal: AbortSignal.timeout(Math.min(6_000, timeoutMs)),
      });
      if (!submitRes.ok) {
        lastErr = `HF FLUX submit HTTP ${submitRes.status}`;
        continue;
      }
      const { event_id } = (await submitRes.json().catch(() => ({}))) as { event_id?: string };
      if (!event_id) continue;

      const sseRes = await fetch(
        `${spaceBase}/gradio_api/call/infer/${encodeURIComponent(event_id)}`,
        {
          headers: { accept: "text/event-stream", "user-agent": "Mozilla/5.0 Lexed/1.0" },
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (!sseRes.ok) continue;

      const parsed = parseGradioImageSsePayload(await sseRes.text());
      if (parsed.error && !parsed.url && !parsed.path) {
        lastErr = parsed.error;
        continue;
      }

      const candidates = [
        ...(parsed.url ? [parsed.url] : []),
        ...(parsed.path ? [`${spaceBase}/gradio_api/file=${parsed.path}`] : []),
      ];
      for (const fileUrl of candidates) {
        const imgRes = await fetch(fileUrl, {
          headers: { "user-agent": "Mozilla/5.0 Lexed/1.0" },
          signal: AbortSignal.timeout(8_000),
        });
        if (!imgRes.ok) continue;
        const buffer = Buffer.from(await imgRes.arrayBuffer());
        const check = isValidImageBuffer(buffer, 2048);
        if (check.valid) {
          return { buffer, mimeType: check.mimeType, provider: "FLUX.1-schnell (Free AI)" };
        }
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(lastErr);
}

export async function generateAiHordeImageBuffer(
  prompt: string,
  options?: { width?: number; height?: number; timeoutMs?: number }
): Promise<{ buffer: Buffer; mimeType: string; provider: string }> {
  // AI Horde requires dimensions divisible by 64
  const width = Math.max(256, Math.round((options?.width ?? 512) / 64) * 64);
  const height = Math.max(256, Math.round((options?.height ?? 512) / 64) * 64);
  const baseTimeoutMs = options?.timeoutMs ?? 32_000;
  const cleanPrompt = prompt.trim().slice(0, 800);

  let selectedModels = [...DEFAULT_HORDE_MODELS];
  try {
    const modelsRes = await fetch(`${AI_HORDE_API}/status/models?type=image`, {
      headers: {
        "Client-Agent": AI_HORDE_CLIENT_AGENT,
        "user-agent": "Mozilla/5.0 Lexed/1.0",
      },
      signal: AbortSignal.timeout(4_500),
    });
    if (modelsRes.ok) {
      const list = (await modelsRes.json().catch(() => [])) as AiHordeModelEntry[];
      if (Array.isArray(list) && list.length > 0) {
        selectedModels = filterSafeFastHordeModels(list);
      }
    }
  } catch {
    // Use default fast SFW models if model lookup fails
  }

  const submitJob = async (w: number, h: number, models?: string[]) =>
    fetch(`${AI_HORDE_API}/generate/async`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        apikey: AI_HORDE_ANON_KEY,
        "Client-Agent": AI_HORDE_CLIENT_AGENT,
        "user-agent": "Mozilla/5.0 Lexed/1.0",
      },
      body: JSON.stringify({
        prompt: cleanPrompt,
        params: {
          width: w,
          height: h,
          steps: 14,
          cfg_scale: 7.0,
          sampler_name: "k_euler_a",
          n: 1,
        },
        nsfw: false,
        censor_nsfw: true,
        r2: true,
        ...(models && models.length > 0 ? { models } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });

  let submitRes = await submitJob(width, height, selectedModels);
  if (submitRes.status === 403 || submitRes.status === 429) {
    await sleep(1_200);
    submitRes = await submitJob(512, 512, DEFAULT_HORDE_MODELS);
  }
  if (submitRes.status === 403 || submitRes.status === 429) {
    await sleep(1_200);
    submitRes = await submitJob(512, 512);
  }

  if (!submitRes.ok) {
    const errDetail = (await submitRes.text().catch(() => "")).slice(0, 140);
    throw new Error(
      `AI Horde submit returned HTTP ${submitRes.status}${errDetail ? `: ${errDetail}` : "."}`
    );
  }

  const submitJson = (await submitRes.json().catch(() => ({}))) as { id?: string };
  const jobId = submitJson.id?.trim();
  if (!jobId) {
    throw new Error("AI Horde did not return a generation job id.");
  }

  const startedAt = Date.now();
  let hardDeadline = startedAt + baseTimeoutMs;
  let done = false;

  while (Date.now() < hardDeadline) {
    await sleep(1_500);
    const checkRes = await fetch(`${AI_HORDE_API}/generate/check/${encodeURIComponent(jobId)}`, {
      headers: {
        "Client-Agent": AI_HORDE_CLIENT_AGENT,
        "user-agent": "Mozilla/5.0 Lexed/1.0",
      },
      signal: AbortSignal.timeout(6_000),
    }).catch(() => null);

    if (!checkRes?.ok) continue;
    const st = (await checkRes.json().catch(() => ({}))) as {
      done?: boolean;
      faulted?: boolean;
      processing?: number;
      is_possible?: boolean;
      wait_time?: number;
    };

    if (st.done) {
      done = true;
      break;
    }
    if (st.faulted || st.is_possible === false) {
      throw new Error("AI Horde generation worker faulted or had no matching workers.");
    }
    // Give actively-processing jobs up to 10s extra grace to finish returning the image
    if ((st.processing ?? 0) > 0 && hardDeadline - Date.now() < 6_000) {
      hardDeadline = Math.min(startedAt + baseTimeoutMs + 10_000, Date.now() + 8_000);
    }
  }

  if (!done) {
    throw new Error("AI Horde generation timed out in worker queue.");
  }

  const statusRes = await fetch(`${AI_HORDE_API}/generate/status/${encodeURIComponent(jobId)}`, {
    headers: {
      "Client-Agent": AI_HORDE_CLIENT_AGENT,
      "user-agent": "Mozilla/5.0 Lexed/1.0",
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (!statusRes.ok) {
    throw new Error(`AI Horde status returned HTTP ${statusRes.status}.`);
  }

  const statusJson = (await statusRes.json().catch(() => ({}))) as {
    generations?: Array<{ img?: string; model?: string; censored?: boolean }>;
  };
  const gen = statusJson.generations?.[0];
  if (!gen?.img || gen.censored) {
    throw new Error("AI Horde did not yield a valid uncensored image.");
  }

  let buffer: Buffer;
  if (gen.img.startsWith("http")) {
    const imgRes = await fetch(gen.img, {
      headers: { "user-agent": "Mozilla/5.0 Lexed/1.0" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!imgRes.ok) {
      throw new Error(`AI Horde image download returned HTTP ${imgRes.status}.`);
    }
    buffer = Buffer.from(await imgRes.arrayBuffer());
  } else {
    buffer = Buffer.from(gen.img, "base64");
  }

  const check = isValidImageBuffer(buffer, 2048);
  if (!check.valid) {
    throw new Error("AI Horde returned a corrupt or undersized image payload.");
  }

  const modelName = gen.model?.trim() || "Stable Diffusion";
  return {
    buffer,
    mimeType: check.mimeType,
    provider: `AI Horde (${modelName})`,
  };
}

export async function generatePollinationsImageBuffer(
  prompt: string,
  options?: { width?: number; height?: number; timeoutMs?: number }
): Promise<{ buffer: Buffer; mimeType: string; provider: string }> {
  const width = options?.width ?? 768;
  const height = options?.height ?? 512;
  const timeoutMs = options?.timeoutMs ?? 10_000;
  const seed = Math.floor(Math.random() * 999_999) + 1;
  const url = `${POLLINATIONS_IMAGE_BASE}/${encodeURIComponent(
    prompt.trim().slice(0, 600)
  )}?width=${width}&height=${height}&nologo=true&seed=${seed}`;

  const response = await fetch(url, {
    headers: { "user-agent": "Mozilla/5.0 Lexed/1.0" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Pollinations returned HTTP ${response.status}.`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const check = isValidImageBuffer(buffer, 2048);
  if (!check.valid) {
    throw new Error("Pollinations returned an invalid image payload.");
  }
  return { buffer, mimeType: check.mimeType, provider: "Pollinations AI" };
}

export async function generateFreeAiImageBuffer(
  prompt: string,
  options?: { width?: number; height?: number; timeoutMs?: number }
): Promise<{ buffer: Buffer; mimeType: string; provider: string }> {
  const errs: string[] = [];

  try {
    return await generatePollinationsImageBuffer(prompt, {
      width: options?.width ?? 768,
      height: options?.height ?? 512,
      timeoutMs: 12_000,
    });
  } catch (err) {
    errs.push(`Pollinations: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    return await generateHuggingFaceFluxImageBuffer(prompt, {
      width: options?.width ?? 768,
      height: options?.height ?? 512,
      timeoutMs: 10_000,
    });
  } catch (err) {
    errs.push(`HF FLUX: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    return await generateAiHordeImageBuffer(prompt, {
      width: options?.width ?? 512,
      height: options?.height ?? 512,
      timeoutMs: options?.timeoutMs ?? 40_000,
    });
  } catch (err) {
    errs.push(`AI Horde: ${err instanceof Error ? err.message : String(err)}`);
  }

  throw new Error(`All free AI image providers failed (${errs.join(" | ")})`);
}

export async function generateFreeAiImage(
  prompt: string,
  options?: { width?: number; height?: number; timeoutMs?: number }
): Promise<FreeImageResult> {
  const { buffer, mimeType, provider } = await generateFreeAiImageBuffer(prompt, options);
  return {
    dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
    mimeType,
    provider,
  };
}

export async function generateAnimateDiffVideo(
  prompt: string,
  timeoutMs = 12_000
): Promise<FreeVideoResult> {
  const { base, motion, steps } = selectAnimateDiffParams(prompt);
  const cleanPrompt = prompt.trim().slice(0, 480);

  const submitRes = await fetch(`${ANIMATEDIFF_SPACE}/call/generate_image`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0 Lexed/1.0" },
    body: JSON.stringify({ data: [cleanPrompt, base, motion, steps] }),
    signal: AbortSignal.timeout(Math.min(8_000, timeoutMs)),
  });
  if (!submitRes.ok) {
    throw new Error(`AnimateDiff submit returned HTTP ${submitRes.status}.`);
  }
  const submitJson = (await submitRes.json().catch(() => ({}))) as { event_id?: string };
  const eventId = submitJson.event_id?.trim();
  if (!eventId) {
    throw new Error("AnimateDiff did not issue a job event id.");
  }

  const sseRes = await fetch(
    `${ANIMATEDIFF_SPACE}/call/generate_image/${encodeURIComponent(eventId)}`,
    {
      headers: { accept: "text/event-stream", "user-agent": "Mozilla/5.0 Lexed/1.0" },
      signal: AbortSignal.timeout(timeoutMs),
    }
  );
  if (!sseRes.ok) {
    throw new Error(`AnimateDiff stream returned HTTP ${sseRes.status}.`);
  }
  const sseText = await sseRes.text();
  const parsed = parseGradioVideoSsePayload(sseText);
  if (parsed.error && !parsed.path && !parsed.url) {
    throw new Error(parsed.error);
  }

  const downloadCandidates = [
    ...(parsed.path ? [`${ANIMATEDIFF_SPACE}/file=${parsed.path}`] : []),
    ...(parsed.path ? [`${ANIMATEDIFF_SPACE}/gradio_api/file=${parsed.path}`] : []),
    ...(parsed.url ? [parsed.url] : []),
  ];

  let lastErr = "Could not download generated video file.";
  for (const candidateUrl of downloadCandidates) {
    try {
      const fileRes = await fetch(candidateUrl, {
        headers: { "user-agent": "Mozilla/5.0 Lexed/1.0" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!fileRes.ok) {
        lastErr = `Video file download returned HTTP ${fileRes.status}.`;
        continue;
      }
      const buf = Buffer.from(await fileRes.arrayBuffer());
      if (!isValidMp4Buffer(buf)) {
        lastErr = "Downloaded file was not a valid MP4 video.";
        continue;
      }
      return {
        dataUrl: `data:video/mp4;base64,${buf.toString("base64")}`,
        mimeType: "video/mp4",
        provider: "AnimateDiff-Lightning (Free AI)",
        summary: `AI video generated for "${cleanPrompt.slice(0, 90)}" (${base})`,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(lastErr);
}
