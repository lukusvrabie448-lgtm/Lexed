export type MediaAspectRatio = "16:9" | "9:16" | "1:1" | "4:3";
export type VideoFormat = "video" | "gif";
export type ImageStylePreset = "natural" | "editorial" | "cinema" | "3d";

export type MediaPipelineStepId = "tavily" | "groq" | "google" | "master";
export type MediaPipelineStepStatus = "pending" | "active" | "done" | "skipped" | "fallback";

export type MediaPipelineStep = {
  id: MediaPipelineStepId;
  label: string;
  provider: string;
  status: MediaPipelineStepStatus;
  detail?: string;
};

export type StudioTemplate = {
  id: string;
  title: string;
  category: string;
  prompt: string;
  imageUrl?: string;
  backdropTone?: string;
  lensNote?: string;
  featured?: boolean;
  aspectRatio?: MediaAspectRatio;
  format?: VideoFormat;
  style?: ImageStylePreset;
};

export const GALAXE_LOGO_URL = "/assets/aistudio/1797641118590_90f34f77.jpg";

export const VIDEO_ASPECT_OPTIONS: Array<{
  value: MediaAspectRatio;
  label: string;
  shortLabel: string;
}> = [
  { value: "16:9", label: "Landscape (16:9)", shortLabel: "16:9" },
  { value: "9:16", label: "Portrait (9:16)", shortLabel: "9:16" },
];

export const IMAGE_ASPECT_OPTIONS: Array<{
  value: MediaAspectRatio;
  label: string;
  shortLabel: string;
}> = [
  { value: "16:9", label: "Landscape (16:9)", shortLabel: "16:9" },
  { value: "9:16", label: "Portrait (9:16)", shortLabel: "9:16" },
  { value: "1:1", label: "Square (1:1)", shortLabel: "1:1" },
  { value: "4:3", label: "Editorial (4:3)", shortLabel: "4:3" },
];

export const VIDEO_FORMAT_OPTIONS: Array<{
  value: VideoFormat;
  label: string;
  description: string;
}> = [
  { value: "video", label: "Video", description: "MP4 reel" },
  { value: "gif", label: "GIF", description: "Looping animation" },
];

export const IMAGE_STYLE_OPTIONS: Array<{
  value: ImageStylePreset;
  label: string;
  description: string;
}> = [
  { value: "natural", label: "Natural", description: "Authentic light" },
  { value: "editorial", label: "Editorial", description: "Magazine frame" },
  { value: "cinema", label: "Cinema", description: "35mm anamorphic" },
  { value: "3d", label: "Sculpted", description: "Tactile render" },
];

export const VIDEO_CATEGORIES = [
  "All",
  "Style",
  "GIFs",
  "Celebration",
  "Creative",
  "Cinema",
] as const;

export const IMAGE_CATEGORIES = [
  "All",
  "Editorial",
  "Portrait",
  "Lifestyle",
  "Creative",
  "Product",
] as const;

export const STUDIO_VIDEO_TEMPLATES: StudioTemplate[] = [
  {
    id: "party-invite",
    title: "Party invite",
    category: "Celebration",
    prompt:
      "Warm handcrafted felt fox standing beside an open sage-green envelope revealing a cream housewarming invitation on a sunlit wooden desk, gentle camera push-in with drifting warm dust motes",
    imageUrl: "/assets/studio/party-invite.jpg",
    lensNote: "50mm macro · Warm daylight",
    featured: true,
    aspectRatio: "16:9",
    format: "video",
  },
  {
    id: "kaleidoscope",
    title: "Kaleidoscope",
    category: "Style",
    prompt:
      "Dynamic surfer carving across a turquoise ocean wave with mirrored kaleidoscope wave echoes radiating through a bright coastal sky, crisp sea spray in slow motion",
    imageUrl: "/assets/studio/kaleidoscope.jpg",
    lensNote: "Slow motion · Prismatic loop",
    aspectRatio: "16:9",
    format: "gif",
  },
  {
    id: "vintage-film",
    title: "Vintage film",
    category: "Creative",
    prompt:
      "Golden hour 35mm vintage film side-profile portrait beside a warm terracotta plaster wall, breeze lifting sunlit hair, subtle organic grain and slow pan",
    imageUrl: "/assets/studio/vintage-film.jpg",
    lensNote: "35mm Kodak · Golden rim",
    aspectRatio: "16:9",
    format: "video",
  },
  {
    id: "living-room-loop",
    title: "Cozy loop",
    category: "GIFs",
    prompt:
      "Charming scruffy gray terrier tilting its head attentively on a taupe sofa beside a bright living room window, playful natural-light seamless loop",
    imageUrl: "/assets/studio/cozy-dog.jpg",
    lensNote: "Seamless 4s GIF · Natural interior",
    featured: true,
    aspectRatio: "16:9",
    format: "gif",
  },
];

export const STUDIO_IMAGE_TEMPLATES: StudioTemplate[] = [
  {
    id: "arch-editorial",
    title: "Pavilion light",
    category: "Editorial",
    prompt:
      "Minimalist travertine concrete gallery pavilion overlooking a still black mirror reflecting pool, late afternoon golden light shaft casting crisp geometric shadows, Leica 35mm photograph",
    imageUrl: "/assets/studio/arch-editorial.jpg",
    lensNote: "35mm Leica · Geometric shadow",
    featured: true,
    aspectRatio: "16:9",
    style: "editorial",
  },
  {
    id: "vintage-portrait",
    title: "Amber profile",
    category: "Portrait",
    prompt:
      "Golden hour 35mm film side-profile portrait in warm amber linen beside a weathered terracotta plaster wall, luminous rim light, shallow depth of field",
    imageUrl: "/assets/studio/vintage-film.jpg",
    lensNote: "85mm f/1.4 · Warm plaster",
    aspectRatio: "4:3",
    style: "cinema",
  },
  {
    id: "felt-craft",
    title: "Desk invitation",
    category: "Creative",
    prompt:
      "Handcrafted stitched felt fox figurine beside a sage-green paper envelope and cream card on a warm timber desk, botanical bokeh window light, tactile commercial photography",
    imageUrl: "/assets/studio/party-invite.jpg",
    lensNote: "50mm studio · Soft window",
    aspectRatio: "4:3",
    style: "natural",
  },
  {
    id: "window-pet",
    title: "Morning sofa",
    category: "Lifestyle",
    prompt:
      "Candid natural-light interior photograph of a scruffy gray terrier sitting attentively on a taupe sofa by tall sunlit windows, rich woven textures, 50mm lens",
    imageUrl: "/assets/studio/cozy-dog.jpg",
    lensNote: "50mm natural · Soft texture",
    featured: true,
    aspectRatio: "16:9",
    style: "natural",
  },
];

const STUDIO_FALLBACK_PHOTOS = [
  "/assets/studio/midnight-espresso.jpg",
  "/assets/studio/tokyo-tram.jpg",
  "/assets/studio/kinetic-chrome.jpg",
  "/assets/studio/monolith-speaker.jpg",
  "/assets/studio/velvet-atelier.jpg",
  "/assets/studio/glasshouse-still.jpg",
  "/assets/studio/arch-editorial.jpg",
  "/assets/studio/vintage-film.jpg",
  "/assets/studio/party-invite.jpg",
  "/assets/studio/kaleidoscope.jpg",
  "/assets/studio/cozy-dog.jpg",
] as const;

const EXTRA_VIDEO_CONCEPTS: Array<Omit<StudioTemplate, "id">> = [
  {
    title: "Midnight espresso",
    category: "Cinema",
    prompt:
      "Macro crane shot of dark espresso crema swirling into cold milk inside a fluted glass on brushed slate, moody tungsten backlight and drifting steam",
    imageUrl: "/assets/studio/midnight-espresso.jpg",
    backdropTone: "linear-gradient(135deg, #1b1613 0%, #2d221c 52%, #0e0e11 100%)",
    lensNote: "100mm macro · Slow push-in",
    aspectRatio: "16:9",
    format: "video",
  },
  {
    title: "Paper lantern drift",
    category: "Celebration",
    prompt:
      "Hundreds of warm glowing silk lanterns ascending above calm twilight lake reflections, subtle crane-up camera sweep with gentle ripples",
    imageUrl: "/assets/studio/party-invite.jpg",
    backdropTone: "linear-gradient(135deg, #1d1512 0%, #3a2314 50%, #0d111a 100%)",
    lensNote: "24mm wide · Crane ascent",
    aspectRatio: "9:16",
    format: "video",
  },
  {
    title: "Kinetic chrome",
    category: "Style",
    prompt:
      "Brushed aluminum sculptural ribbon folding smoothly in soft studio daylight on dark obsidian stone, hypnotic seamless 4-second motion loop",
    imageUrl: "/assets/studio/kinetic-chrome.jpg",
    backdropTone: "linear-gradient(135deg, #17191f 0%, #2b303a 48%, #0c0d10 100%)",
    lensNote: "Seamless loop · Studio key",
    aspectRatio: "16:9",
    format: "gif",
  },
  {
    title: "Rainy Tokyo tram",
    category: "Cinema",
    prompt:
      "Quiet vintage streetcar gliding past wet cedar eaves and warm paper shopfronts in light evening rain, shallow anamorphic bokeh",
    imageUrl: "/assets/studio/tokyo-tram.jpg",
    backdropTone: "linear-gradient(135deg, #11161d 0%, #1d2633 52%, #0b0c10 100%)",
    lensNote: "40mm anamorphic · Pan right",
    aspectRatio: "16:9",
    format: "video",
  },
  {
    title: "Botanical ink",
    category: "GIFs",
    prompt:
      "Delicate sumi ink tendrils blooming through clear water around a white camellia petal, ultra-clean overhead high-speed macro loop",
    imageUrl: "/assets/studio/glasshouse-still.jpg",
    backdropTone: "linear-gradient(135deg, #14171a 0%, #232930 50%, #0a0b0d 100%)",
    lensNote: "Overhead 120fps · Ink loop",
    aspectRatio: "9:16",
    format: "gif",
  },
  {
    title: "Alpine sunrise",
    category: "Creative",
    prompt:
      "Low aerial glide skimming silver morning mist over jagged granite ridge peaks catching first warm apricot sunbeams",
    imageUrl: "/assets/studio/arch-editorial.jpg",
    backdropTone: "linear-gradient(135deg, #181a21 0%, #332c28 50%, #0c0d11 100%)",
    lensNote: "28mm aerial · Dolly forward",
    aspectRatio: "16:9",
    format: "video",
  },
  {
    title: "Turntable dust",
    category: "Style",
    prompt:
      "Close-up brushed steel tonearm dropping onto matte black vinyl under warm window slats with subtle floating dust particles",
    imageUrl: "/assets/studio/monolith-speaker.jpg",
    backdropTone: "linear-gradient(135deg, #181515 0%, #2a2422 50%, #0b0b0d 100%)",
    lensNote: "65mm prime · Seamless spin",
    aspectRatio: "16:9",
    format: "gif",
  },
  {
    title: "Desert wind chime",
    category: "Creative",
    prompt:
      "Sculptural ceramic wind chimes swaying slowly against sculpted red sandstone arches at dusk, calm tactile ambient motion",
    imageUrl: "/assets/studio/vintage-film.jpg",
    backdropTone: "linear-gradient(135deg, #211614 0%, #3a241d 52%, #100d0e 100%)",
    lensNote: "50mm prime · Gentle sway",
    aspectRatio: "9:16",
    format: "video",
  },
];

const EXTRA_IMAGE_CONCEPTS: Array<Omit<StudioTemplate, "id">> = [
  {
    title: "Monolith speaker",
    category: "Product",
    prompt:
      "Minimalist matte anodized aluminum cylinder speaker resting on honed travertine stone beside soft ribbed linen curtain, clean morning side light",
    imageUrl: "/assets/studio/monolith-speaker.jpg",
    backdropTone: "linear-gradient(135deg, #1a1b1f 0%, #2c2f36 52%, #0e0f12 100%)",
    lensNote: "90mm commercial · Travertine",
    aspectRatio: "4:3",
    style: "3d",
  },
  {
    title: "Velvet atelier",
    category: "Editorial",
    prompt:
      "Tailored charcoal wool overcoat draped over a carved walnut chair inside a sunlit Parisian loft with tall molding shadows",
    imageUrl: "/assets/studio/velvet-atelier.jpg",
    backdropTone: "linear-gradient(135deg, #171618 0%, #2b292c 50%, #0d0d10 100%)",
    lensNote: "50mm editorial · Window shaft",
    aspectRatio: "4:3",
    style: "editorial",
  },
  {
    title: "Glasshouse still",
    category: "Lifestyle",
    prompt:
      "Ceramic pour-over kettle and linen notebook on a weathered cedar table inside a misty fern conservatory, crisp dawn clarity",
    imageUrl: "/assets/studio/glasshouse-still.jpg",
    backdropTone: "linear-gradient(135deg, #131a18 0%, #222f2a 52%, #0b0e0d 100%)",
    lensNote: "35mm natural · Conservatory",
    aspectRatio: "16:9",
    style: "natural",
  },
  {
    title: "Silver darkroom",
    category: "Portrait",
    prompt:
      "Intimate black-and-white medium-format portrait of an architect sketching by north skylight, fine silver-halide contrast",
    imageUrl: "/assets/studio/vintage-film.jpg",
    backdropTone: "linear-gradient(135deg, #18181a 0%, #2d2e33 50%, #09090b 100%)",
    lensNote: "80mm monochrome · Skylight",
    aspectRatio: "9:16",
    style: "cinema",
  },
  {
    title: "Amber decanter",
    category: "Product",
    prompt:
      "Hand-blown smoked crystal carafe refracting low golden sunlight across dark oak grain, sharp caustic light patterns",
    imageUrl: "/assets/studio/midnight-espresso.jpg",
    backdropTone: "linear-gradient(135deg, #1f1712 0%, #38271c 50%, #0c0a09 100%)",
    lensNote: "100mm macro · Caustic light",
    aspectRatio: "1:1",
    style: "editorial",
  },
  {
    title: "Kinetic paper",
    category: "Creative",
    prompt:
      "Layered architectural folded cotton paper relief illuminated by grazing oblique raking light, crisp shadow gradients",
    imageUrl: "/assets/studio/kinetic-chrome.jpg",
    backdropTone: "linear-gradient(135deg, #1c1d21 0%, #2f3239 50%, #0d0e11 100%)",
    lensNote: "60mm macro · Raking light",
    aspectRatio: "1:1",
    style: "3d",
  },
  {
    title: "Coastal brutalism",
    category: "Editorial",
    prompt:
      "Board-formed concrete cliffside staircase descending toward calm silver-gray Atlantic tide at overcast twilight",
    imageUrl: "/assets/studio/kaleidoscope.jpg",
    backdropTone: "linear-gradient(135deg, #14171c 0%, #262c36 50%, #0a0c10 100%)",
    lensNote: "28mm wide · Cool twilight",
    aspectRatio: "16:9",
    style: "cinema",
  },
  {
    title: "Matcha ceramic",
    category: "Lifestyle",
    prompt:
      "Hand-thrown stoneware chawan bowl with vibrant whisked froth on dark charred cedar tray, tranquil Kyoto morning ambiance",
    imageUrl: "/assets/studio/cozy-dog.jpg",
    backdropTone: "linear-gradient(135deg, #141915 0%, #252f27 50%, #0a0d0b 100%)",
    lensNote: "50mm f/2 · Zen timber",
    aspectRatio: "4:3",
    style: "natural",
  },
];

const VARIATION_REMIXES = [
  { suffix: "dawn mist", tag: "Soft blue hour", lens: "35mm natural" },
  { suffix: "golden prism", tag: "Warm directional rim", lens: "50mm cinema" },
  { suffix: "monochrome cut", tag: "High-contrast silver", lens: "85mm studio" },
  { suffix: "macro texture", tag: "Close surface study", lens: "100mm macro" },
  { suffix: "architectural wide", tag: "Clean negative space", lens: "24mm editorial" },
] as const;

export function filterStudioTemplates(
  templates: StudioTemplate[],
  category: string
): StudioTemplate[] {
  if (!category || category === "All") return templates;
  return templates.filter(item => item.category.toLowerCase() === category.toLowerCase());
}

/**
 * Generates an unbounded, deterministic stream of creative suggestion cards for infinite scroll
 * so users can continuously browse fresh prompts with visual photography within any selected category.
 */
export function generateStudioSuggestionBatch(
  kind: "image" | "video",
  category: string,
  page: number,
  pageSize = 6
): StudioTemplate[] {
  const safePage = Math.max(0, Math.floor(page));
  const safeSize = Math.max(1, Math.min(24, Math.floor(pageSize)));
  const primaryPool = kind === "video" ? STUDIO_VIDEO_TEMPLATES : STUDIO_IMAGE_TEMPLATES;
  const extraPool = (kind === "video" ? EXTRA_VIDEO_CONCEPTS : EXTRA_IMAGE_CONCEPTS).map(
    (item, idx) => ({
      ...item,
      id: `${kind}-concept-${idx}`,
    })
  );
  const combined = [...primaryPool, ...extraPool];
  const filtered = filterStudioTemplates(combined, category);
  const sourcePool = filtered.length > 0 ? filtered : combined;

  if (safePage === 0) {
    const initialMatches = filterStudioTemplates(primaryPool, category);
    const remaining = sourcePool.filter(item => !initialMatches.some(m => m.id === item.id));
    return [...initialMatches, ...remaining].slice(0, safeSize).map((item, idx) => ({
      ...item,
      imageUrl: item.imageUrl || STUDIO_FALLBACK_PHOTOS[idx % STUDIO_FALLBACK_PHOTOS.length],
    }));
  }

  const out: StudioTemplate[] = [];
  const startOffset = safePage * safeSize;
  for (let i = 0; i < safeSize; i += 1) {
    const globalIdx = startOffset + i;
    const base = sourcePool[globalIdx % sourcePool.length];
    const cycle = Math.floor(globalIdx / sourcePool.length);
    const fallbackPhoto =
      STUDIO_FALLBACK_PHOTOS[(globalIdx + cycle) % STUDIO_FALLBACK_PHOTOS.length];
    const resolvedPhoto =
      cycle === 0 ? base.imageUrl || fallbackPhoto : STUDIO_FALLBACK_PHOTOS[(globalIdx * 3 + cycle) % STUDIO_FALLBACK_PHOTOS.length];
    if (cycle === 0 && !primaryPool.some(p => p.id === base.id)) {
      out.push({
        ...base,
        id: `${base.id}-p${safePage}-${i}`,
        featured: false,
        imageUrl: resolvedPhoto,
      });
      continue;
    }
    const remix = VARIATION_REMIXES[(globalIdx + cycle) % VARIATION_REMIXES.length];
    out.push({
      ...base,
      id: `${base.id}-p${safePage}-${i}`,
      title: `${base.title} · ${remix.suffix}`,
      prompt: `${base.prompt}, ${remix.tag.toLowerCase()}, ${remix.lens}`,
      lensNote: `${remix.lens} · ${remix.tag}`,
      featured: false,
      imageUrl: resolvedPhoto,
      backdropTone:
        base.backdropTone ??
        "linear-gradient(135deg, #16171a 0%, #24262b 52%, #0c0d0f 100%)",
    });
  }
  return out;
}

export function getDimensionsForAspectRatio(
  aspectRatio: MediaAspectRatio
): { width: number; height: number } {
  switch (aspectRatio) {
    case "9:16":
      return { width: 720, height: 1280 };
    case "1:1":
      return { width: 960, height: 960 };
    case "4:3":
      return { width: 1024, height: 768 };
    case "16:9":
    default:
      return { width: 1280, height: 720 };
  }
}

export function normalizeMediaAspectRatio(
  value: unknown,
  fallback: MediaAspectRatio = "16:9"
): MediaAspectRatio {
  if (value === "16:9" || value === "9:16" || value === "1:1" || value === "4:3") {
    return value;
  }
  return fallback;
}

export function normalizeVideoFormat(value: unknown): VideoFormat {
  return value === "gif" ? "gif" : "video";
}

export function normalizeImageStyle(value: unknown): ImageStylePreset {
  if (value === "editorial" || value === "cinema" || value === "3d" || value === "natural") {
    return value;
  }
  return "natural";
}

export function buildInitialMediaPipelineSteps(
  kind: "image" | "video",
  format: VideoFormat = "video",
  promptHint?: string
): MediaPipelineStep[] {
  const shortTopic = promptHint?.trim().slice(0, 48);
  const topicNote = shortTopic
    ? `"${shortTopic}${promptHint && promptHint.trim().length > 48 ? "…" : ""}"`
    : "your prompt";

  if (kind === "video") {
    return [
      {
        id: "tavily",
        label: "Research visual references",
        provider: "Context Search",
        status: "pending",
        detail: `Gathering lighting, mood, and motion cues for ${topicNote}`,
      },
      {
        id: "groq",
        label: "Plan storyboard shots",
        provider: "Shot Direction",
        status: "pending",
        detail: "Structuring 3-shot camera motion and visual transitions",
      },
      {
        id: "google",
        label: format === "gif" ? "Render looping keyframes" : "Synthesize cinema video",
        provider: "Video Synthesis",
        status: "pending",
        detail:
          format === "gif"
            ? "Generating seamless animated frames for loop output"
            : "Generating 720p widescreen video sequence",
      },
      {
        id: "master",
        label: format === "gif" ? "Encode looping GIF" : "Finalize MP4 reel",
        provider: "Reel Output",
        status: "pending",
        detail:
          format === "gif"
            ? "Optimizing color palette and frame timing"
            : "Packaging final video stream for playback",
      },
    ];
  }
  return [
    {
      id: "tavily",
      label: "Gather visual references",
      provider: "Visual Grounding",
      status: "pending",
      detail: `Checking real-world surface, lighting, and subject refs for ${topicNote}`,
    },
    {
      id: "groq",
      label: "Compose photographic brief",
      provider: "Prompt Direction",
      status: "pending",
      detail: "Refining lens framing, color palette, and lighting cues",
    },
    {
      id: "google",
      label: "Render studio artwork",
      provider: "Image Synthesis",
      status: "pending",
      detail: "Generating high-resolution frame from visual brief",
    },
    {
      id: "master",
      label: "Prepare downloadable asset",
      provider: "Asset Delivery",
      status: "pending",
      detail: "Verifying framing and packaging PNG output",
    },
  ];
}
