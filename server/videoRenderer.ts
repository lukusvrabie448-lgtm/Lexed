import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type { MotionElement, MotionVideoPlan } from "../shared/motionVideo";
import type { MediaAspectRatio } from "../shared/mediaStudio";

type RGB = [number, number, number];

function resolveRenderSize(aspectRatio: MediaAspectRatio = "16:9"): {
  baseW: number;
  baseH: number;
  outW: number;
  outH: number;
  zoomW: number;
  zoomH: number;
} {
  switch (aspectRatio) {
    case "9:16":
      return { baseW: 540, baseH: 960, outW: 720, outH: 1280, zoomW: 900, zoomH: 1600 };
    case "1:1":
      return { baseW: 640, baseH: 640, outW: 960, outH: 960, zoomW: 1200, zoomH: 1200 };
    case "4:3":
      return { baseW: 768, baseH: 576, outW: 1024, outH: 768, zoomW: 1280, zoomH: 960 };
    case "16:9":
    default:
      return { baseW: 960, baseH: 540, outW: 1280, outH: 720, zoomW: 1600, zoomH: 900 };
  }
}

function parseColor(color: string, fallback: RGB = [56, 189, 248]): RGB {
  const clean = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(1, 3), 16),
      parseInt(clean.slice(3, 5), 16),
      parseInt(clean.slice(5, 7), 16),
    ];
  }
  if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
      parseInt(clean[3] + clean[3], 16),
    ];
  }
  return fallback;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function blendPixel(
  buf: Uint8Array,
  idx: number,
  r: number,
  g: number,
  b: number,
  alpha: number
) {
  if (alpha <= 0.005) return;
  const a = alpha > 1 ? 1 : alpha;
  const inv = 1 - a;
  buf[idx] = buf[idx] * inv + r * a;
  buf[idx + 1] = buf[idx + 1] * inv + g * a;
  buf[idx + 2] = buf[idx + 2] * inv + b * a;
}

function addGlowPixel(
  buf: Uint8Array,
  idx: number,
  r: number,
  g: number,
  b: number,
  alpha: number
) {
  if (alpha <= 0.005) return;
  const a = alpha > 1 ? 1 : alpha;
  const nr = buf[idx] + r * a;
  const ng = buf[idx + 1] + g * a;
  const nb = buf[idx + 2] + b * a;
  buf[idx] = nr > 255 ? 255 : nr;
  buf[idx + 1] = ng > 255 ? 255 : ng;
  buf[idx + 2] = nb > 255 ? 255 : nb;
}

function drawDisc(
  buf: Uint8Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  radius: number,
  rgb: RGB,
  opacity: number,
  additive: boolean
) {
  const minX = Math.max(0, Math.floor(cx - radius));
  const maxX = Math.min(w - 1, Math.ceil(cx + radius));
  const minY = Math.max(0, Math.floor(cy - radius));
  const maxY = Math.min(h - 1, Math.ceil(cy + radius));
  const r2 = radius * radius;
  if (r2 <= 1) return;
  const invR2 = 1 / r2;

  for (let y = minY; y <= maxY; y += 1) {
    const dy = y - cy;
    const dy2 = dy * dy;
    let idx = (y * w + minX) * 4;
    for (let x = minX; x <= maxX; x += 1) {
      const dx = x - cx;
      const d2 = dx * dx + dy2;
      if (d2 < r2) {
        const k = 1 - d2 * invR2;
        const a = k * k * opacity;
        if (additive) addGlowPixel(buf, idx, rgb[0], rgb[1], rgb[2], a);
        else blendPixel(buf, idx, rgb[0], rgb[1], rgb[2], a);
      }
      idx += 4;
    }
  }
}

function drawLineSegment(
  buf: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thickness: number,
  rgb: RGB,
  opacity: number
) {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
  const half = Math.max(1, thickness * 0.6);
  for (let s = 0; s <= steps; s += 1) {
    const u = s / steps;
    const px = x0 + (x1 - x0) * u;
    const py = y0 + (y1 - y0) * u;
    drawDisc(buf, w, h, px, py, half + 1, rgb, opacity * 0.65, true);
  }
}

function drawElementFrame(
  buf: Uint8Array,
  w: number,
  h: number,
  el: MotionElement,
  t: number,
  sec: number,
  camPanX: number,
  camPanY: number,
  camZoom: number
) {
  const eased = easeInOutCubic(t);
  const rawX = lerp(el.xStart, el.xEnd, eased) * w;
  const rawY = lerp(el.yStart, el.yEnd, eased) * h;
  const cx = (rawX - w / 2) * camZoom + w / 2 + camPanX;
  const cy = (rawY - h / 2) * camZoom + h / 2 + camPanY;
  const scale = lerp(el.scaleStart, el.scaleEnd, eased) * camZoom;
  const rot =
    (lerp(el.rotationStartDeg ?? 0, el.rotationEndDeg ?? 0, eased) * Math.PI) /
    180;
  const opacity = el.opacity ?? 0.78;
  const speed = el.speed ?? 1;
  const count = el.count ?? 18;
  const rgb = parseColor(el.color);
  const rgb2 = parseColor(el.secondaryColor || el.color, rgb);

  switch (el.kind) {
    case "horizon": {
      const startY = Math.max(0, Math.min(h - 1, Math.round(cy)));
      const span = Math.max(1, h - startY);
      const aFill = opacity * 0.85;
      const invFill = 1 - aFill;
      for (let y = startY; y < h; y += 1) {
        const f = (y - startY) / span;
        const r = lerp(rgb[0], rgb2[0] * 0.45, f) * aFill;
        const g = lerp(rgb[1], rgb2[1] * 0.45, f) * aFill;
        const b = lerp(rgb[2], rgb2[2] * 0.45, f) * aFill;
        const isRim = y - startY < 2;
        let idx = y * w * 4;
        for (let x = 0; x < w; x += 1) {
          if (isRim) {
            addGlowPixel(buf, idx, rgb2[0], rgb2[1], rgb2[2], opacity * 0.55);
          } else {
            buf[idx] = buf[idx] * invFill + r;
            buf[idx + 1] = buf[idx + 1] * invFill + g;
            buf[idx + 2] = buf[idx + 2] * invFill + b;
          }
          idx += 4;
        }
      }
      break;
    }

    case "orb": {
      const radius = Math.min(w, h) * 0.15 * scale;
      drawDisc(buf, w, h, cx, cy, radius * 1.4, rgb2, opacity * 0.45, true);
      drawDisc(buf, w, h, cx, cy, radius * 0.75, rgb, opacity * 0.85, true);
      drawDisc(buf, w, h, cx, cy, radius * 0.3, [255, 255, 255], opacity * 0.6, true);
      break;
    }

    case "wave": {
      const bands = Math.min(3, Math.max(2, Math.round(count / 8)));
      for (let b = 0; b < bands; b += 1) {
        const amp = (9 + b * 5) * scale;
        const freq = 0.014 + b * 0.004;
        const baseY = cy + (b - bands / 2) * 12;
        const c = b % 2 === 0 ? rgb : rgb2;
        const bandAlpha = Math.max(0.14, opacity * (0.38 - b * 0.07));
        const inv = 1 - bandAlpha;
        const cr = c[0] * bandAlpha;
        const cg = c[1] * bandAlpha;
        const cb = c[2] * bandAlpha;
        const phase = sec * speed * (1.5 + b * 0.3) + b;
        for (let x = 0; x < w; x += 1) {
          const waveY = Math.round(baseY + Math.sin(x * freq + phase) * amp);
          const minY = Math.max(0, waveY);
          if (minY < h) {
            addGlowPixel(buf, (minY * w + x) * 4, c[0], c[1], c[2], opacity * 0.55);
            if (minY + 1 < h) {
              addGlowPixel(buf, ((minY + 1) * w + x) * 4, c[0], c[1], c[2], opacity * 0.35);
            }
          }
          for (let y = minY + 2; y < h; y += 1) {
            const idx = (y * w + x) * 4;
            buf[idx] = buf[idx] * inv + cr;
            buf[idx + 1] = buf[idx + 1] * inv + cg;
            buf[idx + 2] = buf[idx + 2] * inv + cb;
          }
        }
      }
      break;
    }

    case "grid": {
      const horizonY = Math.max(16, Math.min(h - 16, cy));
      const lines = Math.min(10, Math.max(5, count));
      for (let i = -lines; i <= lines; i += 2) {
        drawLineSegment(buf, w, h, cx, horizonY, cx + i * 56 * scale, h, 1.2, rgb, opacity * 0.35);
      }
      const rows = 6;
      const scroll = (sec * speed * 0.5) % 1;
      for (let r = 0; r < rows; r += 1) {
        const frac = Math.pow((r + scroll) / rows, 1.85);
        const y = Math.round(lerp(horizonY, h, frac));
        if (y >= 0 && y < h) {
          let idx = y * w * 4;
          for (let x = 0; x < w; x += 1) {
            addGlowPixel(buf, idx, rgb[0], rgb[1], rgb[2], opacity * 0.35);
            idx += 4;
          }
        }
      }
      break;
    }

    case "beam": {
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      const halfW = Math.max(10, w * 0.075 * scale);
      const invHalfW = 1 / halfW;
      for (let y = 0; y < h; y += 1) {
        const dySin = (y - cy) * sin;
        let idx = y * w * 4;
        for (let x = 0; x < w; x += 1) {
          const perp = Math.abs((x - cx) * cos + dySin);
          if (perp < halfW) {
            const k = 1 - perp * invHalfW;
            addGlowPixel(buf, idx, rgb[0], rgb[1], rgb[2], k * k * opacity * 0.36);
          }
          idx += 4;
        }
      }
      break;
    }

    case "ring": {
      const radius = Math.min(w, h) * 0.2 * scale;
      const outer = radius * 1.24;
      const ringThickness = Math.max(2, 3 * scale);
      const minX = Math.max(0, Math.floor(cx - outer - ringThickness));
      const maxX = Math.min(w - 1, Math.ceil(cx + outer + ringThickness));
      const minY = Math.max(0, Math.floor(cy - outer - ringThickness));
      const maxY = Math.min(h - 1, Math.ceil(cy + outer + ringThickness));
      const rMin2 = Math.pow(Math.max(0, radius - ringThickness), 2);
      const rMax2 = Math.pow(radius + ringThickness, 2);
      const oMin2 = Math.pow(Math.max(0, outer - ringThickness), 2);
      const oMax2 = Math.pow(outer + ringThickness, 2);

      for (let y = minY; y <= maxY; y += 1) {
        const dy = y - cy;
        const dy2 = dy * dy;
        let idx = (y * w + minX) * 4;
        for (let x = minX; x <= maxX; x += 1) {
          const dx = x - cx;
          const d2 = dx * dx + dy2;
          if (d2 >= rMin2 && d2 <= rMax2) {
            const d1 = Math.abs(Math.sqrt(d2) - radius);
            if (d1 < ringThickness) {
              addGlowPixel(buf, idx, rgb[0], rgb[1], rgb[2], (1 - d1 / ringThickness) * opacity * 0.9);
            }
          } else if (d2 >= oMin2 && d2 <= oMax2) {
            const d2v = Math.abs(Math.sqrt(d2) - outer);
            if (d2v < ringThickness * 0.7) {
              addGlowPixel(buf, idx, rgb2[0], rgb2[1], rgb2[2], (1 - d2v / ringThickness) * opacity * 0.55);
            }
          }
          idx += 4;
        }
      }
      break;
    }

    case "silhouettes": {
      const peaks = Math.max(5, Math.min(18, count));
      const inv = 1 - opacity * 0.92;
      const sr = rgb[0] * opacity * 0.92;
      const sg = rgb[1] * opacity * 0.92;
      const sb = rgb[2] * opacity * 0.92;
      const shift = (cx - w * 0.5) * 0.015;
      for (let x = 0; x < w; x += 1) {
        const nx = (x / w) * peaks - shift;
        const wave =
          Math.abs(Math.sin(nx * 1.3 + 0.6)) * 0.6 +
          Math.abs(Math.cos(nx * 2.4)) * 0.4;
        const topY = Math.max(0, Math.round(cy - wave * h * 0.24 * scale));
        for (let y = topY; y < h; y += 1) {
          const idx = (y * w + x) * 4;
          buf[idx] = buf[idx] * inv + sr;
          buf[idx + 1] = buf[idx + 1] * inv + sg;
          buf[idx + 2] = buf[idx + 2] * inv + sb;
        }
      }
      break;
    }

    case "trail": {
      let prevX = cx;
      let prevY = cy;
      for (let i = 1; i <= 16; i += 1) {
        const localT = Math.max(0, t - (16 - i) * 0.018);
        const localE = easeInOutCubic(localT);
        const px =
          (lerp(el.xStart, el.xEnd, localE) * w - w / 2) * camZoom +
          w / 2 +
          camPanX;
        const py =
          (lerp(el.yStart, el.yEnd, localE) * h - h / 2) * camZoom +
          h / 2 +
          camPanY +
          Math.sin(localT * 10 * speed + i * 0.3) * 8 * scale;
        if (i > 1) {
          drawLineSegment(buf, w, h, prevX, prevY, px, py, 2.8 * scale, rgb, (i / 16) * opacity);
        }
        prevX = px;
        prevY = py;
      }
      break;
    }

    case "particles": {
      const total = Math.min(36, Math.max(6, count));
      for (let i = 0; i < total; i += 1) {
        const seed = Math.sin(i * 78.233) * 43758.5453;
        const fracSeed = seed - Math.floor(seed);
        const localProgress = (t * speed + fracSeed) % 1;
        const px =
          lerp(el.xStart, el.xEnd, localProgress) * w +
          Math.sin(sec * 2 + i) * 20 * scale +
          (fracSeed - 0.5) * w * 0.55 +
          camPanX;
        const py =
          lerp(el.yStart, el.yEnd, localProgress) * h +
          Math.cos(sec * 1.6 + i * 1.3) * 14 * scale +
          ((i % 7) - 3) * 15 +
          camPanY;
        const radius = (2.6 + (i % 4) * 1.5) * scale;
        const twinkle = 0.4 + 0.6 * Math.abs(Math.sin(sec * 2.5 + i));
        drawDisc(
          buf,
          w,
          h,
          px,
          py,
          radius,
          i % 3 === 0 ? rgb2 : rgb,
          opacity * twinkle,
          true
        );
      }
      break;
    }
  }
}

export async function renderMotionPlanToMp4DataUrl(
  plan: MotionVideoPlan,
  options?: { aspectRatio?: MediaAspectRatio }
): Promise<string | null> {
  const size = resolveRenderSize(options?.aspectRatio);
  const width = size.baseW;
  const height = size.baseH;
  const fps = 30;
  const durationSec = Math.max(4, Math.min(6, Math.round(plan.durationSec || 5)));
  const totalFrames = durationSec * fps;
  const outPath = path.join(os.tmpdir(), `lexed-video-${crypto.randomUUID()}.mp4`);

  try {
    const skyTop = parseColor(plan.skyTop, [6, 9, 19]);
    const skyBottom = parseColor(plan.skyBottom, [22, 32, 56]);
    const accent = parseColor(plan.accentColor, [56, 189, 248]);

    // Precompute static sky gradient backdrop once
    const baseBackdrop = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      const fy = y / (height - 1);
      const sr = lerp(skyTop[0], skyBottom[0], fy);
      const sg = lerp(skyTop[1], skyBottom[1], fy);
      const sb = lerp(skyTop[2], skyBottom[2], fy);
      const dy = (y / height - 0.45) * 1.4;
      const dy2 = dy * dy;
      let idx = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const dx = (x / width - 0.52) * 1.4;
        const d2 = dx * dx + dy2;
        const glow = d2 < 1 ? (1 - d2) * (1 - d2) * 0.2 : 0;
        baseBackdrop[idx] = Math.min(255, sr + accent[0] * glow);
        baseBackdrop[idx + 1] = Math.min(255, sg + accent[1] * glow);
        baseBackdrop[idx + 2] = Math.min(255, sb + accent[2] * glow);
        baseBackdrop[idx + 3] = 255;
        idx += 4;
      }
    }

    const frameBuf = new Uint8Array(width * height * 4);

    const ffmpeg = spawn(
      "ffmpeg",
      [
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        `${width}x${height}`,
        "-r",
        String(fps),
        "-i",
        "pipe:0",
        "-vf",
        `scale=${size.outW}:${size.outH}:flags=lanczos,vignette=PI/6,eq=contrast=1.05:saturation=1.1`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
        outPath,
      ],
      { stdio: ["pipe", "ignore", "pipe"] }
    );

    let stderr = "";
    ffmpeg.stderr.on("data", chunk => {
      stderr += String(chunk);
    });

    const exitPromise = new Promise<number>((resolve, reject) => {
      ffmpeg.on("error", reject);
      ffmpeg.on("close", code => resolve(code ?? 1));
    });

    for (let frame = 0; frame < totalFrames; frame += 1) {
      const t = frame / Math.max(1, totalFrames - 1);
      const sec = t * durationSec;
      const eased = easeInOutCubic(t);

      frameBuf.set(baseBackdrop);

      const camZoom = lerp(plan.cameraZoomStart, plan.cameraZoomEnd, eased);
      const camPanX = plan.cameraPanX * width * eased;
      const camPanY = plan.cameraPanY * height * eased;

      for (const el of plan.elements) {
        drawElementFrame(frameBuf, width, height, el, t, sec, camPanX, camPanY, camZoom);
      }

      const canContinue = ffmpeg.stdin.write(frameBuf);
      if (!canContinue) {
        await new Promise<void>(resolve => ffmpeg.stdin.once("drain", resolve));
      }
    }

    ffmpeg.stdin.end();
    const exitCode = await exitPromise;
    if (exitCode !== 0) {
      console.warn("[VideoRenderer] ffmpeg exited with", exitCode, stderr.slice(-240));
      return null;
    }

    const mp4Bytes = await fs.readFile(outPath);
    if (mp4Bytes.length < 256) return null;
    return `data:video/mp4;base64,${mp4Bytes.toString("base64")}`;
  } catch (error) {
    console.warn(
      "[VideoRenderer] Falling back to client motion plan:",
      error instanceof Error ? error.message : String(error)
    );
    return null;
  } finally {
    await fs.unlink(outPath).catch(() => undefined);
  }
}

export type StoryboardShotInput = {
  buffer: Buffer;
  mimeType: string;
  cameraMove?: "dolly-in" | "dolly-out" | "pan-right" | "pan-left" | "crane-up";
};

function buildShotZoompanFilter(
  cameraMove: StoryboardShotInput["cameraMove"],
  frames: number,
  aspectRatio: MediaAspectRatio = "16:9"
): string {
  const size = resolveRenderSize(aspectRatio);
  const baseScale = `scale=${size.zoomW}:${size.zoomH}:force_original_aspect_ratio=increase,crop=${size.zoomW}:${size.zoomH}`;
  const outRes = `${size.outW}x${size.outH}`;
  switch (cameraMove) {
    case "dolly-out":
      return `${baseScale},zoompan=z='max(1.16-0.0016*on,1.0)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${outRes}:fps=30`;
    case "pan-right":
      return `${baseScale},zoompan=z='1.12':x='min((iw-iw/zoom)*on/${frames},iw-iw/zoom)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${outRes}:fps=30`;
    case "pan-left":
      return `${baseScale},zoompan=z='1.12':x='max((iw-iw/zoom)*(1-on/${frames}),0)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${outRes}:fps=30`;
    case "crane-up":
      return `${baseScale},zoompan=z='min(1.04+0.001*on,1.15)':x='iw/2-(iw/zoom/2)':y='max((ih-ih/zoom)*(1-on/${frames}),0)':d=${frames}:s=${outRes}:fps=30`;
    case "dolly-in":
    default:
      return `${baseScale},zoompan=z='min(zoom+0.0014,1.16)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${outRes}:fps=30`;
  }
}

export async function renderStoryboardSlideshowMp4DataUrl(
  shots: StoryboardShotInput[],
  options?: { aspectRatio?: MediaAspectRatio }
): Promise<string | null> {
  if (!shots.length) return null;
  if (shots.length === 1) {
    return renderImageBufferToMp4DataUrl(shots[0].buffer, shots[0].mimeType, options);
  }

  const aspectRatio = options?.aspectRatio ?? "16:9";
  const id = crypto.randomUUID();
  const tempFiles: string[] = [];
  const outPath = path.join(os.tmpdir(), `lexed-reel-${id}.mp4`);
  const shotDurationSec = 3.0;
  const shotFrames = Math.round(shotDurationSec * 30);
  const fadeSec = 0.45;

  try {
    const inputs: string[] = [];
    const filters: string[] = [];

    for (let i = 0; i < shots.length; i += 1) {
      const shot = shots[i];
      const ext = shot.mimeType.includes("png") ? "png" : shot.mimeType.includes("webp") ? "webp" : "jpg";
      const filePath = path.join(os.tmpdir(), `lexed-shot-${id}-${i}.${ext}`);
      tempFiles.push(filePath);
      await fs.writeFile(filePath, shot.buffer);
      inputs.push("-loop", "1", "-t", String(shotDurationSec), "-i", filePath);
      const zp = buildShotZoompanFilter(shot.cameraMove, shotFrames, aspectRatio);
      filters.push(`[${i}:v]${zp},setsar=1[v${i}]`);
    }

    let prevLabel = "v0";
    for (let i = 1; i < shots.length; i += 1) {
      const offset = Number((i * (shotDurationSec - fadeSec)).toFixed(2));
      const outLabel = i === shots.length - 1 ? "merged" : `xf${i}`;
      filters.push(`[${prevLabel}][v${i}]xfade=transition=fade:duration=${fadeSec}:offset=${offset}[${outLabel}]`);
      prevLabel = outLabel;
    }

    filters.push(`[${prevLabel}]vignette=PI/6,eq=contrast=1.06:saturation=1.1,format=yuv420p[vout]`);

    const exitCode = await new Promise<number>((resolve, reject) => {
      const ffmpeg = spawn(
        "ffmpeg",
        [
          "-y",
          ...inputs,
          "-filter_complex",
          filters.join(";"),
          "-map",
          "[vout]",
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "20",
          "-movflags",
          "+faststart",
          "-f",
          "mp4",
          outPath,
        ],
        { stdio: ["ignore", "ignore", "pipe"] }
      );
      ffmpeg.on("error", reject);
      ffmpeg.on("close", code => resolve(code ?? 1));
    });

    if (exitCode !== 0) return null;
    const mp4Bytes = await fs.readFile(outPath);
    if (mp4Bytes.length < 256) return null;
    return `data:video/mp4;base64,${mp4Bytes.toString("base64")}`;
  } catch (error) {
    console.warn(
      "[VideoRenderer] Storyboard cinema stitching failed:",
      error instanceof Error ? error.message : String(error)
    );
    return null;
  } finally {
    await Promise.all([
      ...tempFiles.map(file => fs.unlink(file).catch(() => undefined)),
      fs.unlink(outPath).catch(() => undefined),
    ]);
  }
}

export async function renderImageBufferToMp4DataUrl(
  imageBuffer: Buffer,
  mimeType: string,
  options?: { aspectRatio?: MediaAspectRatio }
): Promise<string | null> {
  const size = resolveRenderSize(options?.aspectRatio);
  const ext = mimeType.includes("png") ? "png" : mimeType.includes("webp") ? "webp" : "jpg";
  const id = crypto.randomUUID();
  const inPath = path.join(os.tmpdir(), `lexed-img-${id}.${ext}`);
  const outPath = path.join(os.tmpdir(), `lexed-imgvid-${id}.mp4`);

  try {
    await fs.writeFile(inPath, imageBuffer);

    const exitCode = await new Promise<number>((resolve, reject) => {
      const ffmpeg = spawn(
        "ffmpeg",
        [
          "-y",
          "-loop",
          "1",
          "-i",
          inPath,
          "-vf",
          `scale=${size.zoomW}:${size.zoomH}:force_original_aspect_ratio=increase,crop=${size.zoomW}:${size.zoomH},zoompan=z='min(zoom+0.0011,1.15)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=150:s=${size.outW}x${size.outH}:fps=30,vignette=PI/6,eq=contrast=1.05:saturation=1.1,format=yuv420p`,
          "-t",
          "5",
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "20",
          "-movflags",
          "+faststart",
          "-f",
          "mp4",
          outPath,
        ],
        { stdio: ["ignore", "ignore", "pipe"] }
      );
      ffmpeg.on("error", reject);
      ffmpeg.on("close", code => resolve(code ?? 1));
    });

    if (exitCode !== 0) return null;
    const mp4Bytes = await fs.readFile(outPath);
    if (mp4Bytes.length < 256) return null;
    return `data:video/mp4;base64,${mp4Bytes.toString("base64")}`;
  } catch (error) {
    console.warn(
      "[VideoRenderer] Image-to-motion ffmpeg fallback failed:",
      error instanceof Error ? error.message : String(error)
    );
    return null;
  } finally {
    await fs.unlink(inPath).catch(() => undefined);
    await fs.unlink(outPath).catch(() => undefined);
  }
}

export async function renderMp4BufferToGifDataUrl(
  mp4Buffer: Buffer,
  options?: { aspectRatio?: MediaAspectRatio; fps?: number; maxDurationSec?: number }
): Promise<string | null> {
  const aspectRatio = options?.aspectRatio ?? "16:9";
  const fps = Math.max(8, Math.min(15, options?.fps ?? 12));
  const maxDurationSec = Math.max(2, Math.min(6, options?.maxDurationSec ?? 5));
  const targetWidth = aspectRatio === "9:16" ? 360 : aspectRatio === "1:1" ? 420 : 540;
  const id = crypto.randomUUID();
  const inPath = path.join(os.tmpdir(), `lexed-gif-in-${id}.mp4`);
  const outPath = path.join(os.tmpdir(), `lexed-gif-out-${id}.gif`);

  try {
    await fs.writeFile(inPath, mp4Buffer);
    const vf = `fps=${fps},scale=${targetWidth}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3`;
    const exitCode = await new Promise<number>((resolve, reject) => {
      const ffmpeg = spawn(
        "ffmpeg",
        [
          "-y",
          "-t",
          String(maxDurationSec),
          "-i",
          inPath,
          "-vf",
          vf,
          "-loop",
          "0",
          "-f",
          "gif",
          outPath,
        ],
        { stdio: ["ignore", "ignore", "pipe"] }
      );
      ffmpeg.on("error", reject);
      ffmpeg.on("close", code => resolve(code ?? 1));
    });

    if (exitCode !== 0) return null;
    const gifBytes = await fs.readFile(outPath);
    if (gifBytes.length < 256) return null;
    return `data:image/gif;base64,${gifBytes.toString("base64")}`;
  } catch (error) {
    console.warn(
      "[VideoRenderer] MP4-to-GIF conversion failed:",
      error instanceof Error ? error.message : String(error)
    );
    return null;
  } finally {
    await fs.unlink(inPath).catch(() => undefined);
    await fs.unlink(outPath).catch(() => undefined);
  }
}

export async function renderMotionPlanToPngDataUrl(
  plan: MotionVideoPlan,
  options?: { aspectRatio?: MediaAspectRatio }
): Promise<string | null> {
  const size = resolveRenderSize(options?.aspectRatio ?? "4:3");
  const width = size.baseW;
  const height = size.baseH;
  const outPath = path.join(os.tmpdir(), `lexed-img-${crypto.randomUUID()}.png`);

  try {
    const skyTop = parseColor(plan.skyTop, [6, 9, 19]);
    const skyBottom = parseColor(plan.skyBottom, [22, 32, 56]);
    const accent = parseColor(plan.accentColor, [56, 189, 248]);
    const frameBuf = new Uint8Array(width * height * 4);

    for (let y = 0; y < height; y += 1) {
      const fy = y / (height - 1);
      const sr = lerp(skyTop[0], skyBottom[0], fy);
      const sg = lerp(skyTop[1], skyBottom[1], fy);
      const sb = lerp(skyTop[2], skyBottom[2], fy);
      const dy = (y / height - 0.45) * 1.4;
      const dy2 = dy * dy;
      let idx = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const dx = (x / width - 0.52) * 1.4;
        const d2 = dx * dx + dy2;
        const glow = d2 < 1 ? (1 - d2) * (1 - d2) * 0.22 : 0;
        frameBuf[idx] = Math.min(255, sr + accent[0] * glow);
        frameBuf[idx + 1] = Math.min(255, sg + accent[1] * glow);
        frameBuf[idx + 2] = Math.min(255, sb + accent[2] * glow);
        frameBuf[idx + 3] = 255;
        idx += 4;
      }
    }

    const t = 0.55;
    const sec = t * (plan.durationSec || 5);
    const eased = easeInOutCubic(t);
    const camZoom = lerp(plan.cameraZoomStart, plan.cameraZoomEnd, eased);
    const camPanX = plan.cameraPanX * width * eased;
    const camPanY = plan.cameraPanY * height * eased;
    for (const el of plan.elements) {
      drawElementFrame(frameBuf, width, height, el, t, sec, camPanX, camPanY, camZoom);
    }

    const exitCode = await new Promise<number>((resolve, reject) => {
      const ffmpeg = spawn(
        "ffmpeg",
        [
          "-y",
          "-f",
          "rawvideo",
          "-pix_fmt",
          "rgba",
          "-s",
          `${width}x${height}`,
          "-i",
          "pipe:0",
          "-frames:v",
          "1",
          "-f",
          "image2",
          "-vcodec",
          "png",
          outPath,
        ],
        { stdio: ["pipe", "ignore", "pipe"] }
      );
      ffmpeg.on("error", reject);
      ffmpeg.on("close", code => resolve(code ?? 1));
      ffmpeg.stdin.write(frameBuf);
      ffmpeg.stdin.end();
    });

    if (exitCode !== 0) return null;
    const pngBytes = await fs.readFile(outPath);
    if (pngBytes.length < 256) return null;
    return `data:image/png;base64,${pngBytes.toString("base64")}`;
  } catch (error) {
    console.warn(
      "[VideoRenderer] PNG still synthesis fallback failed:",
      error instanceof Error ? error.message : String(error)
    );
    return null;
  } finally {
    await fs.unlink(outPath).catch(() => undefined);
  }
}

