import { Type } from "@google/genai";
import { createAiClient, getGeminiApiKey } from "./google-clients";
import {
  isGoogleDailyQuotaExhausted,
  markGoogleModelCooldown,
  orderGoogleCandidateModels,
} from "./google-resilience";
import { generateAndStoreVisualAsset, type SavedVisualAsset } from "./visual-assets";

export type DeliverableDomain =
  | "presentation_deck"
  | "editorial_web"
  | "data_dashboard"
  | "document_report"
  | "game_simulation"
  | "interactive_app";

export type PlannedVisualSlot = {
  slot: string;
  caption: string;
  imagePrompt: string;
  placementHint: string;
};

export function classifyDeliverableDomain(
  prompt: string,
  history: Array<{ role: string; content: string }> = []
): DeliverableDomain {
  const recentUser = history
    .filter(m => m.role === "user")
    .slice(-3)
    .map(m => m.content)
    .join(" ");
  const combined = `${prompt}\n${recentUser}`.toLowerCase();

  // Priority 1: Work Presentations & Slideshows (must never turn into blocky 2D games)
  if (
    /\b(?:slide\s*show|slide\s*deck|slides|presentation|pitch\s*deck|keynote|investor\s*deck|sales\s*deck|board\s*deck|quarterly\s*review|qbr|powerpoint|pptx|google\s*slides)\b/i.test(
      prompt
    ) ||
    (/\b(?:deck|slides|presentation|slideshow)\b/i.test(combined) &&
      !/\b(?:build|create|code|make)\s+(?:a\s+)?(?:2d|3d|arcade|platformer|shooter|rpg|puzzle)\s+game\b/i.test(
        prompt
      ))
  ) {
    return "presentation_deck";
  }

  // Priority 2: Reports, Proposals, Case Studies & Documents
  if (
    /\b(?:report|proposal|whitepaper|executive\s*summary|case\s*study|memo|briefing|brochure|playbook|handbook|research\s*brief|project\s*plan)\b/i.test(
      prompt
    )
  ) {
    return "document_report";
  }

  // Priority 3: Data Dashboards & Business Tools
  if (
    /\b(?:dashboard|analytics|kpi|metrics|crm|admin\s*panel|revenue\s*tracker|okr|roadmap\s*tracker|kanban|inventory|finance\s*tracker|budget\s*app|project\s*tracker)\b/i.test(
      prompt
    )
  ) {
    return "data_dashboard";
  }

  // Priority 4: Editorial Web Pages, Portfolios, SaaS Showcase Sites
  if (
    /\b(?:landing\s*page|website|portfolio|company\s*site|marketing\s*site|brand\s*page|showcase|agency|product\s*page|editorial|lookbook|event\s*page|waitlist)\b/i.test(
      prompt
    )
  ) {
    return "editorial_web";
  }

  // Priority 5: Explicit Games & Physics Simulations
  if (
    /\b(?:game|platformer|arcade|puzzle|shooter|rpg|minecraft|geometry\s*dash|chess|sudoku|tetris|snake|pong|flappy|mario|zelda|racing|physics\s*sim|particle\s*sim|3d\s*world)\b/i.test(
      prompt
    )
  ) {
    return "game_simulation";
  }

  return "interactive_app";
}

export function shouldGenerateVisualAssets(
  domain: DeliverableDomain,
  prompt: string,
  hasExistingArtifact = false
): boolean {
  if (domain === "game_simulation") return false;
  if (/\b(?:image|images|photo|photos|picture|pictures|visual|visuals|illustration|artwork|cover|hero\s*art|photography)\b/i.test(prompt)) {
    return true;
  }
  if (hasExistingArtifact) return false;
  return (
    domain === "presentation_deck" ||
    domain === "editorial_web" ||
    domain === "document_report"
  );
}

export function buildDomainArchitectureGuidance(
  domain: DeliverableDomain,
  assets: SavedVisualAsset[],
  assetMode: "url" | "local_file"
): string {
  const assetList =
    assets.length > 0
      ? `\n\nGenerated Real Visual Assets (EMBED THESE REAL IMAGES via <img> tags — never draw blocky boxes or fake SVG cartoons in place of photography/artwork!):\n${assets
          .map((asset, idx) => {
            const src = assetMode === "local_file" ? `./${asset.fileName}` : asset.urlPath;
            return `- Visual ${idx + 1}: src="${src}" | Subject: ${asset.caption}`;
          })
          .join("\n")}\nImage Rendering Rules:\n- Use crisp <img src="..." alt="..." referrerpolicy="no-referrer" style="object-fit: cover; ..." /> inside clean aspect-ratio containers (rounded corners, subtle border, never stretched).\n- Never invent placeholder URLs like unsplash.com or picsum.photos; use ONLY the exact src paths listed above.\n- Attach a subtle CSS fallback background + graceful onerror handler on <img> so layout stays polished in every state.`
      : "";

  switch (domain) {
    case "presentation_deck":
      return `Deliverable Architecture: EXECUTIVE PRESENTATION / SLIDESHOW STUDIO (Lexed Craft Standard)
STRICT ANTI-GAME & ANTI-SLOP RULES:
- DO NOT emit an HTML5 <canvas> game loop, requestAnimationFrame physics, pixel blocks, or WASD game controls. This is a polished business/creative SLIDESHOW, NOT a 2D game!
- DO NOT build ugly generic dark boxes with two plain buttons. Build a cinema-grade 16:9 presentation experience with deep domain understanding:
  1. Contextual Narrative Arc (6 to 10 thoughtful slides): Extract every relevant detail, goal, metric, audience, and nuance from the User Request & conversation history. Every slide must carry real substance (concise scannable headlines <= 10 words, 3-4 meaningful insights or structured cards, real supporting copy, zero lorem ipsum or generic filler).
  2. Varied Slide Layout Archetypes (never repeat the same card grid on every slide!):
     - Slide 1: Cover Hero with bold editorial typography, presenter/subtitle metadata, and full-bleed or split visual artwork.
     - Slide 2: Executive Thesis / Context Overview (split layout or asymmetric editorial grid with highlighted key stat).
     - Slide 3: Problem vs. Opportunity / Strategic Pillars (numbered visual columns with crisp iconography).
     - Slide 4: Visual Showcase / Product or Concept Deep-Dive (real <img> artwork + annotated callouts).
     - Slide 5: Data & Metrics Slide (clean inline SVG bar/line/donut chart with real domain-appropriate figures & tabular-nums KPI callouts — NEVER blocky HTML5 game primitives).
     - Slide 6: Architecture / Workflow / Process Diagram (clean connected step flow or layered bento layout).
     - Slide 7+: Roadmap / Case Impact / Closing Call-to-Action with key takeaways.
  3. Interactive Presenter Chrome:
     - Clean 16:9 responsive stage centered in the viewport with subtle top bar (Deck Title, Slide X / Y pill-free counter, Overview Grid button [G], Speaker Notes toggle [N], Fullscreen toggle [F], Print/Export PDF button).
     - Collapsible or bottom/side Thumbnail Filmstrip for one-click slide jumping.
     - Full keyboard navigation: ArrowRight / ArrowDown / Space / PageDown -> next slide; ArrowLeft / ArrowUp / PageUp -> previous slide; Home/End -> first/last; G -> Slide Grid Overview; N -> Presenter Notes drawer; F -> Fullscreen.
     - Smooth CSS slide transitions (opacity/transform) & @media print { @page { size: landscape; } } rules so printing/exporting PDF produces clean 1-slide-per-page output.
  4. Aesthetic Polish:
     - Choose an intentional editorial palette matching the prompt's subject (e.g. crisp alabaster & deep slate/indigo for executive/SaaS strategy, warm stone & terracotta for architecture/design, obsidian & luminous teal/amber for deep tech/AI) with high >= 4.5:1 contrast and refined system sans/serif typography hierarchy.${assetList}`;

    case "editorial_web":
      return `Deliverable Architecture: EDITORIAL WEB & BRAND SHOWCASE (Lexed Craft Standard)
- Never emit HTML5 <canvas> games or blocky placeholder boxes. Build a refined, responsive multi-section web application tailored 100% to the user's subject and context.
- Clear typographic scale, generous whitespace, asymmetric editorial hero featuring real <img> visuals, interactive tabs/filters/modals where useful, responsive mobile layout, crisp SVG icons, and subtle compositor transitions.${assetList}`;

    case "document_report":
      return `Deliverable Architecture: EXECUTIVE DOCUMENT / PROPOSAL STUDIO (Lexed Craft Standard)
- Build an interactive, printable editorial report/proposal/brief with sticky Table of Contents navigation, executive KPI summary header, real embedded <img> hero/section imagery, clean inline SVG charts/tables, callout boxes, and @media print styling — NEVER a game or blocky canvas.${assetList}`;

    case "data_dashboard":
      return `Deliverable Architecture: HIGH-CRAFT WORKSPACE & ANALYTICS DASHBOARD
- Build a clean single-elevation SaaS workspace with left navigation or filter toolbar, tabular-nums KPI strip, interactive inline SVG/Chart visualizations, sortable/filterable data table or board, detail drawer/modal, and empty/search states tailored strictly to the user's business domain.${assetList}`;

    case "game_simulation":
      return `Canvas Engineering Discipline: Output complete, directly runnable HTML5 + inline CSS + modern ES6 JavaScript. Clamp animation delta-time (Math.min(dt, 0.05)), size <canvas> cleanly for devicePixelRatio and window resize, attach safe null-checked listeners for keyboard (Arrow keys, WASD, Space, R) and pointer/touch input, unlock Web Audio only inside a user gesture, wrap localStorage/sessionStorage in try/catch with an in-memory fallback, and verify rich gameplay feedback.`;

    default:
      return `Deliverable Architecture: INTERACTIVE WEB APPLICATION
- Tailor layout, controls, domain logic, and typography strictly to the user's exact request and conversation context. Never default to a game loop unless requested. Ensure clean responsive UI, safe storage fallback, and reliable interactive flows.${assetList}`;
  }
}

const VISUAL_SLOTS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    slots: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          slot: { type: Type.STRING },
          caption: { type: Type.STRING },
          imagePrompt: { type: Type.STRING },
          placementHint: { type: Type.STRING },
        },
        required: ["slot", "caption", "imagePrompt", "placementHint"],
      },
    },
  },
  required: ["slots"],
};

function buildDeterministicVisualSlots(
  prompt: string,
  domain: DeliverableDomain,
  count: number
): PlannedVisualSlot[] {
  const cleanSubject = prompt
    .replace(/\b(?:build|create|make|generate|design|a|an|the|slideshow|slide\s*deck|presentation|pitch\s*deck|website|landing\s*page|report)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180) || "modern enterprise strategy";

  const templates: PlannedVisualSlot[] =
    domain === "presentation_deck"
      ? [
          {
            slot: "cover-hero",
            caption: `Cover visual for ${cleanSubject}`,
            imagePrompt: `Editorial architectural photography and sleek conceptual visual representing ${cleanSubject}, dramatic natural lighting, clean minimalist depth, ultra sharp 35mm lens, no text overlays`,
            placementHint: "Slide 1 Cover Hero",
          },
          {
            slot: "concept-showcase",
            caption: `Core vision showcase for ${cleanSubject}`,
            imagePrompt: `Modern high-craft editorial illustration and realistic studio scene depicting ${cleanSubject} in action, clean balanced composition, natural materials, subtle depth of field, no text`,
            placementHint: "Slide 3/4 Feature or Showcase Split",
          },
          {
            slot: "future-impact",
            caption: `Future impact visual for ${cleanSubject}`,
            imagePrompt: `Wide cinematic atmospheric photograph illustrating the outcome and real-world impact of ${cleanSubject}, warm golden hour rim light, crisp details, editorial magazine photography, no text`,
            placementHint: "Slide 6/7 Impact or Closing Slide",
          },
        ]
      : [
          {
            slot: "hero-visual",
            caption: `Hero banner visual for ${cleanSubject}`,
            imagePrompt: `High-craft editorial hero photography for ${cleanSubject}, clean studio composition, luminous natural lighting, sharp modern optics, no text overlays`,
            placementHint: "Hero section banner",
          },
          {
            slot: "feature-visual",
            caption: `Editorial feature visual for ${cleanSubject}`,
            imagePrompt: `Clean modern conceptual scene showcasing ${cleanSubject}, balanced composition, refined color palette, editorial photography, no text`,
            placementHint: "Primary feature showcase",
          },
        ];

  return templates.slice(0, Math.max(1, Math.min(3, count)));
}

export async function planVisualSlotsForBrief(
  prompt: string,
  domain: DeliverableDomain,
  history: Array<{ role: string; content: string }> = [],
  count = 3
): Promise<PlannedVisualSlot[]> {
  const capped = Math.max(1, Math.min(3, count));
  const apiKey = getGeminiApiKey();
  if (!apiKey) return buildDeterministicVisualSlots(prompt, domain, capped);

  const recentHistory = history
    .slice(-4)
    .map(m => `${m.role.toUpperCase()}: ${m.content.slice(0, 400)}`)
    .join("\n");

  const candidates = orderGoogleCandidateModels([
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-4-hydrogen",
  ]);
  const client = createAiClient(apiKey);

  for (const model of candidates) {
    try {
      const response = await client.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              {
                text: [
                  `Plan ${capped} bespoke, high-impact 16:9 visual image prompts for a ${domain.replace(/_/g, " ")} deliverable.`,
                  "Each prompt MUST depict the specific subject matter from the User Request & Context cleanly with photographic or high-craft editorial art direction (lighting, lens, composition, mood) and NEVER ask for embedded text/words inside the image.",
                  recentHistory ? `Recent conversation:\n${recentHistory}` : "",
                  `User Request: ${prompt.trim().slice(0, 800)}`,
                ]
                  .filter(Boolean)
                  .join("\n\n"),
              },
            ],
          },
        ],
        config: {
          responseMimeType: "application/json",
          responseSchema: VISUAL_SLOTS_SCHEMA,
          temperature: 0.5,
          abortSignal: AbortSignal.timeout(7_000),
        },
      });
      const text = response.text?.trim();
      if (text) {
        const parsed = JSON.parse(text) as { slots?: PlannedVisualSlot[] };
        const valid = (parsed.slots ?? [])
          .filter(s => s?.imagePrompt?.trim().length > 10)
          .slice(0, capped);
        if (valid.length > 0) return valid;
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (isGoogleDailyQuotaExhausted(429, msg) || /429|503|quota|rate|abort|timeout/i.test(msg)) {
        markGoogleModelCooldown(model, 90_000);
      }
    }
  }

  return buildDeterministicVisualSlots(prompt, domain, capped);
}

export async function generateWorkDeliverableAssets(params: {
  prompt: string;
  domain: DeliverableDomain;
  history?: Array<{ role: string; content: string }>;
  count?: number;
  filePrefix?: string;
}): Promise<SavedVisualAsset[]> {
  const count = params.count ?? (params.domain === "presentation_deck" ? 3 : 2);
  const slots = await planVisualSlotsForBrief(
    params.prompt,
    params.domain,
    params.history ?? [],
    count
  );

  const settled = await Promise.allSettled(
    slots.map((slot, idx) =>
      generateAndStoreVisualAsset(slot.imagePrompt, `${slot.caption} (${slot.placementHint})`, {
        width: 1024,
        height: 576,
        timeoutMs: 14_000,
        fileName: params.filePrefix ? `${params.filePrefix}-${idx + 1}.jpg` : undefined,
      })
    )
  );

  return settled
    .filter(
      (res): res is PromiseFulfilledResult<SavedVisualAsset | null> =>
        res.status === "fulfilled" && Boolean(res.value)
    )
    .map(res => res.value!);
}
