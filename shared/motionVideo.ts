export type MotionLayerType =
  | "horizon"
  | "orb"
  | "wave"
  | "grid"
  | "beam"
  | "ring"
  | "silhouettes"
  | "particles"
  | "trail";

export type MotionElement = {
  kind: MotionLayerType;
  color: string;
  secondaryColor?: string;
  xStart: number;
  yStart: number;
  xEnd: number;
  yEnd: number;
  scaleStart: number;
  scaleEnd: number;
  rotationStartDeg?: number;
  rotationEndDeg?: number;
  opacity?: number;
  speed?: number;
  count?: number;
  glow?: number;
};

export type MotionVideoPlan = {
  title: string;
  summary: string;
  durationSec: number;
  aspectRatio: "16:9";
  skyTop: string;
  skyBottom: string;
  accentColor: string;
  cameraPanX: number;
  cameraPanY: number;
  cameraZoomStart: number;
  cameraZoomEnd: number;
  caption: string;
  elements: MotionElement[];
};

const VALID_KINDS = new Set<MotionLayerType>([
  "horizon",
  "orb",
  "wave",
  "grid",
  "beam",
  "ring",
  "silhouettes",
  "particles",
  "trail",
]);

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function sanitizeColor(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) return trimmed;
  if (/^(?:rgb|hsl)a?\(\s*[-0-9.,%\s/]+\)$/i.test(trimmed)) return trimmed;
  return fallback;
}

export function normalizeMotionVideoPlan(
  raw: unknown,
  fallbackPrompt: string
): MotionVideoPlan {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawElements = Array.isArray(obj.elements) ? obj.elements : [];
  const elements: MotionElement[] = rawElements
    .slice(0, 10)
    .map((entry): MotionElement | null => {
      if (!entry || typeof entry !== "object") return null;
      const item = entry as Record<string, unknown>;
      const kind =
        typeof item.kind === "string" && VALID_KINDS.has(item.kind as MotionLayerType)
          ? (item.kind as MotionLayerType)
          : "orb";
      return {
        kind,
        color: sanitizeColor(item.color, "#67e8f9"),
        secondaryColor: item.secondaryColor
          ? sanitizeColor(item.secondaryColor, "#a78bfa")
          : undefined,
        xStart: clamp(Number(item.xStart), -0.2, 1.2, 0.25),
        yStart: clamp(Number(item.yStart), -0.2, 1.2, 0.55),
        xEnd: clamp(Number(item.xEnd), -0.2, 1.2, 0.75),
        yEnd: clamp(Number(item.yEnd), -0.2, 1.2, 0.45),
        scaleStart: clamp(Number(item.scaleStart), 0.15, 3, 0.9),
        scaleEnd: clamp(Number(item.scaleEnd), 0.15, 3, 1.2),
        rotationStartDeg: clamp(Number(item.rotationStartDeg), -360, 360, 0),
        rotationEndDeg: clamp(Number(item.rotationEndDeg), -360, 360, 18),
        opacity: clamp(Number(item.opacity), 0.08, 1, 0.75),
        speed: clamp(Number(item.speed), 0.25, 3.5, 1),
        count: Math.round(clamp(Number(item.count), 3, 60, 18)),
        glow: clamp(Number(item.glow), 0, 48, 16),
      };
    })
    .filter((el): el is MotionElement => el !== null);

  if (elements.length === 0) {
    elements.push(
      {
        kind: "horizon",
        color: "#0f172a",
        secondaryColor: "#1e293b",
        xStart: 0.5,
        yStart: 0.62,
        xEnd: 0.5,
        yEnd: 0.58,
        scaleStart: 1,
        scaleEnd: 1.05,
        opacity: 0.9,
      },
      {
        kind: "orb",
        color: "#38bdf8",
        secondaryColor: "#818cf8",
        xStart: 0.25,
        yStart: 0.52,
        xEnd: 0.75,
        yEnd: 0.42,
        scaleStart: 0.85,
        scaleEnd: 1.15,
        opacity: 0.85,
        glow: 28,
      },
      {
        kind: "particles",
        color: "#e0f2fe",
        xStart: 0.2,
        yStart: 0.7,
        xEnd: 0.8,
        yEnd: 0.2,
        scaleStart: 1,
        scaleEnd: 1.2,
        count: 28,
        opacity: 0.7,
        speed: 1.2,
      }
    );
  }

  const title =
    typeof obj.title === "string" && obj.title.trim()
      ? obj.title.trim().slice(0, 80)
      : fallbackPrompt.trim().slice(0, 64) || "Lexed Motion Clip";
  const summary =
    typeof obj.summary === "string" && obj.summary.trim()
      ? obj.summary.trim().slice(0, 260)
      : `Generated a 5-second motion concept for "${fallbackPrompt.trim().slice(0, 80)}".`;
  const caption =
    typeof obj.caption === "string" ? obj.caption.trim().slice(0, 90) : title;

  return {
    title,
    summary,
    durationSec: clamp(Number(obj.durationSec), 4, 8, 5),
    aspectRatio: "16:9",
    skyTop: sanitizeColor(obj.skyTop, "#060913"),
    skyBottom: sanitizeColor(obj.skyBottom, "#162038"),
    accentColor: sanitizeColor(obj.accentColor, "#38bdf8"),
    cameraPanX: clamp(Number(obj.cameraPanX), -0.15, 0.15, 0.04),
    cameraPanY: clamp(Number(obj.cameraPanY), -0.15, 0.15, -0.02),
    cameraZoomStart: clamp(Number(obj.cameraZoomStart), 0.95, 1.15, 1),
    cameraZoomEnd: clamp(Number(obj.cameraZoomEnd), 0.95, 1.25, 1.08),
    caption,
    elements,
  };
}
