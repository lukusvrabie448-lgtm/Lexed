import type { MotionElement, MotionVideoPlan } from "@shared/motionVideo";

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function hexOrCssWithAlpha(color: string, alpha: number): string {
  const clean = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) {
    const r = parseInt(clean.slice(1, 3), 16);
    const g = parseInt(clean.slice(3, 5), 16);
    const b = parseInt(clean.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
  }
  return clean;
}

function drawElement(
  ctx: CanvasRenderingContext2D,
  el: MotionElement,
  t: number,
  rawSec: number,
  width: number,
  height: number
) {
  const eased = easeInOutCubic(t);
  const cx = lerp(el.xStart, el.xEnd, eased) * width;
  const cy = lerp(el.yStart, el.yEnd, eased) * height;
  const scale = lerp(el.scaleStart, el.scaleEnd, eased);
  const rot =
    ((lerp(el.rotationStartDeg ?? 0, el.rotationEndDeg ?? 0, eased)) * Math.PI) /
    180;
  const alpha = el.opacity ?? 0.78;
  const speed = el.speed ?? 1;
  const count = el.count ?? 18;
  const glow = el.glow ?? 16;

  ctx.save();
  ctx.globalAlpha = alpha;
  if (glow > 0) {
    ctx.shadowColor = el.color;
    ctx.shadowBlur = glow;
  }

  switch (el.kind) {
    case "horizon": {
      const grad = ctx.createLinearGradient(0, cy - height * 0.08, 0, height);
      grad.addColorStop(0, hexOrCssWithAlpha(el.color, 0.85));
      grad.addColorStop(1, hexOrCssWithAlpha(el.secondaryColor || "#05070e", 0.98));
      ctx.fillStyle = grad;
      ctx.fillRect(-width * 0.2, cy, width * 1.4, height - cy + height * 0.25);

      ctx.strokeStyle = hexOrCssWithAlpha(el.secondaryColor || el.color, 0.6);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-width * 0.2, cy);
      ctx.lineTo(width * 1.2, cy);
      ctx.stroke();
      break;
    }

    case "orb": {
      const radius = Math.min(width, height) * 0.11 * scale;
      const grad = ctx.createRadialGradient(
        cx - radius * 0.25,
        cy - radius * 0.25,
        radius * 0.08,
        cx,
        cy,
        radius * 1.45
      );
      grad.addColorStop(0, "#ffffff");
      grad.addColorStop(0.28, el.color);
      grad.addColorStop(0.7, hexOrCssWithAlpha(el.secondaryColor || el.color, 0.45));
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.45, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case "wave": {
      const bands = Math.min(5, Math.max(2, Math.round(count / 6)));
      for (let b = 0; b < bands; b += 1) {
        ctx.beginPath();
        const amp = (18 + b * 9) * scale;
        const freq = 0.008 + b * 0.0025;
        const yOffset = cy + (b - bands / 2) * 18;
        ctx.moveTo(-width * 0.1, height * 1.1);
        for (let x = -width * 0.1; x <= width * 1.1; x += 18) {
          const y =
            yOffset +
            Math.sin(x * freq + rawSec * speed * (1.4 + b * 0.25) + b) * amp;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(width * 1.1, height * 1.1);
        ctx.closePath();
        ctx.fillStyle = hexOrCssWithAlpha(
          b % 2 === 0 ? el.color : el.secondaryColor || el.color,
          Math.max(0.12, alpha * (0.45 - b * 0.07))
        );
        ctx.fill();
        ctx.strokeStyle = hexOrCssWithAlpha(el.color, 0.55);
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      break;
    }

    case "grid": {
      ctx.strokeStyle = hexOrCssWithAlpha(el.color, 0.35);
      ctx.lineWidth = 1.2;
      const horizonY = cy;
      const vanishX = cx;
      const lines = Math.min(24, Math.max(8, count));
      for (let i = -lines; i <= lines; i += 1) {
        const bottomX = vanishX + i * 95 * scale;
        ctx.beginPath();
        ctx.moveTo(vanishX, horizonY);
        ctx.lineTo(bottomX, height * 1.15);
        ctx.stroke();
      }
      const rows = 10;
      const scroll = (rawSec * speed * 0.5) % 1;
      for (let r = 0; r < rows; r += 1) {
        const frac = Math.pow((r + scroll) / rows, 1.85);
        const y = lerp(horizonY, height * 1.1, frac);
        ctx.beginPath();
        ctx.moveTo(-width * 0.1, y);
        ctx.lineTo(width * 1.1, y);
        ctx.stroke();
      }
      break;
    }

    case "beam": {
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      const beamW = width * 0.16 * scale;
      const beamH = height * 1.5;
      const grad = ctx.createLinearGradient(0, -beamH * 0.5, 0, beamH * 0.5);
      grad.addColorStop(0, "rgba(0,0,0,0)");
      grad.addColorStop(0.5, hexOrCssWithAlpha(el.color, 0.45));
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(-beamW * 0.5, -beamH * 0.5, beamW, beamH);
      break;
    }

    case "ring": {
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      const radius = Math.min(width, height) * 0.18 * scale;
      ctx.strokeStyle = el.color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 1.72);
      ctx.stroke();

      ctx.strokeStyle = hexOrCssWithAlpha(el.secondaryColor || el.color, 0.5);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 1.24, Math.PI * 0.35, Math.PI * 2.1);
      ctx.stroke();
      break;
    }

    case "silhouettes": {
      const peaks = Math.min(18, Math.max(4, count));
      ctx.beginPath();
      ctx.moveTo(-width * 0.15, height * 1.15);
      for (let i = 0; i <= peaks; i += 1) {
        const px = lerp(-width * 0.12, width * 1.12, i / peaks) + (cx - width * 0.5) * 0.35;
        const wave = Math.abs(Math.sin(i * 1.7 + 0.6)) * 0.6 + Math.abs(Math.cos(i * 2.9)) * 0.4;
        const py = cy - wave * height * 0.24 * scale;
        ctx.lineTo(px, py);
      }
      ctx.lineTo(width * 1.15, height * 1.15);
      ctx.closePath();
      ctx.fillStyle = hexOrCssWithAlpha(el.color, 0.92);
      ctx.fill();
      break;
    }

    case "trail": {
      ctx.strokeStyle = el.color;
      ctx.lineWidth = 3.5 * scale;
      ctx.lineCap = "round";
      ctx.beginPath();
      for (let i = 0; i <= 28; i += 1) {
        const localT = Math.max(0, t - (28 - i) * 0.012);
        const px = lerp(el.xStart, el.xEnd, easeInOutCubic(localT)) * width;
        const py =
          lerp(el.yStart, el.yEnd, easeInOutCubic(localT)) * height +
          Math.sin(localT * 10 * speed + i * 0.25) * 14 * scale;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      break;
    }

    case "particles": {
      const total = Math.min(60, Math.max(6, count));
      for (let i = 0; i < total; i += 1) {
        const seed = Math.sin(i * 78.233) * 43758.5453;
        const fracSeed = seed - Math.floor(seed);
        const localProgress = (t * speed + fracSeed) % 1;
        const px =
          lerp(el.xStart, el.xEnd, localProgress) * width +
          Math.sin(rawSec * 2 + i) * 34 * scale +
          (fracSeed - 0.5) * width * 0.55;
        const py =
          lerp(el.yStart, el.yEnd, localProgress) * height +
          Math.cos(rawSec * 1.6 + i * 1.3) * 26 * scale +
          ((i % 7) - 3) * 24;
        const radius = (1.6 + (i % 4) * 1.15) * scale;
        ctx.fillStyle = hexOrCssWithAlpha(
          i % 3 === 0 ? el.secondaryColor || el.color : el.color,
          0.35 + 0.65 * Math.abs(Math.sin(rawSec * 2.5 + i))
        );
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
  }

  ctx.restore();
}

export function drawMotionFrame(
  ctx: CanvasRenderingContext2D,
  plan: MotionVideoPlan,
  elapsedSec: number,
  width: number,
  height: number
) {
  const duration = Math.max(1, plan.durationSec);
  const t = Math.max(0, Math.min(1, elapsedSec / duration));
  const eased = easeInOutCubic(t);

  // Sky backdrop gradient
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, plan.skyTop);
  sky.addColorStop(1, plan.skyBottom);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  // Subtle radial atmospheric glow
  const glowGrad = ctx.createRadialGradient(
    width * (0.5 + eased * 0.08),
    height * 0.42,
    20,
    width * 0.5,
    height * 0.5,
    width * 0.65
  );
  glowGrad.addColorStop(0, hexOrCssWithAlpha(plan.accentColor, 0.22));
  glowGrad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glowGrad;
  ctx.fillRect(0, 0, width, height);

  // Camera zoom & pan transform
  const zoom = lerp(plan.cameraZoomStart, plan.cameraZoomEnd, eased);
  const panX = plan.cameraPanX * width * eased;
  const panY = plan.cameraPanY * height * eased;
  ctx.save();
  ctx.translate(width / 2 + panX, height / 2 + panY);
  ctx.scale(zoom, zoom);
  ctx.translate(-width / 2, -height / 2);

  for (const element of plan.elements) {
    drawElement(ctx, element, t, elapsedSec, width, height);
  }
  ctx.restore();

  // Cinematic vignette
  const vignette = ctx.createRadialGradient(
    width / 2,
    height / 2,
    width * 0.28,
    width / 2,
    height / 2,
    width * 0.72
  );
  vignette.addColorStop(0, "rgba(0,0,0,0)");
  vignette.addColorStop(1, "rgba(0,0,0,0.48)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);

  // Subtle title / caption lower-third fade
  if (plan.caption) {
    const captionAlpha =
      t < 0.12 ? t / 0.12 : t > 0.86 ? Math.max(0, (1 - t) / 0.14) : 1;
    ctx.save();
    ctx.globalAlpha = captionAlpha * 0.88;
    ctx.fillStyle = "rgba(5, 8, 16, 0.45)";
    ctx.fillRect(28, height - 64, Math.min(width - 56, 520), 36);
    ctx.fillStyle = "#f8fafc";
    ctx.font = "500 15px Inter, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText(plan.caption.slice(0, 66), 42, height - 46);
    ctx.restore();
  }
}

function pickRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
    "video/mp4",
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported !== "function" || MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return undefined;
}

export async function renderMotionVideoBlob(
  plan: MotionVideoPlan,
  onProgress?: (percent: number) => void
): Promise<string> {
  if (typeof document === "undefined" || typeof MediaRecorder === "undefined") {
    throw new Error("Video recording is not supported in this browser.");
  }

  const width = 960;
  const height = 540;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not initialize 2D canvas for video rendering.");
  }

  const streamFn = (canvas as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream }).captureStream;
  if (typeof streamFn !== "function") {
    throw new Error("Browser does not support canvas video stream capture.");
  }

  const stream = streamFn.call(canvas, 30);
  const mimeType = pickRecorderMimeType();
  const recorder = mimeType
    ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_800_000 })
    : new MediaRecorder(stream);

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = event => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };

  const durationMs = Math.max(2500, Math.round(plan.durationSec * 1000));

  return new Promise<string>((resolve, reject) => {
    recorder.onerror = () => {
      stream.getTracks().forEach(track => track.stop());
      reject(new Error("Video encoding failed inside MediaRecorder."));
    };

    recorder.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      const blob = new Blob(chunks, { type: mimeType || "video/webm" });
      if (blob.size === 0) {
        reject(new Error("Rendered video file was empty."));
        return;
      }
      resolve(URL.createObjectURL(blob));
    };

    drawMotionFrame(ctx, plan, 0, width, height);
    recorder.start(250);

    const startTime = performance.now();
    const timer = window.setInterval(() => {
      const elapsedMs = performance.now() - startTime;
      const elapsedSec = Math.min(plan.durationSec, elapsedMs / 1000);
      drawMotionFrame(ctx, plan, elapsedSec, width, height);
      onProgress?.(Math.min(98, Math.round((elapsedMs / durationMs) * 100)));
      if (elapsedMs >= durationMs) {
        window.clearInterval(timer);
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
      }
    }, 33);
  });
}
