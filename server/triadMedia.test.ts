import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LEXED_CREATOR_IDENTITY_PROMPT,
  LEXED_CREATOR_NAME,
} from "../shared/creatorIdentity";
import {
  GALAXE_LOGO_URL,
  STUDIO_IMAGE_TEMPLATES,
  STUDIO_VIDEO_TEMPLATES,
  buildInitialMediaPipelineSteps,
  filterStudioTemplates,
  generateStudioSuggestionBatch,
  getDimensionsForAspectRatio,
  normalizeImageStyle,
  normalizeMediaAspectRatio,
  normalizeVideoFormat,
} from "../shared/mediaStudio";
import {
  composeTriadImagePrompt,
  extractTavilyVisualNotes,
  isGooglePaidOrQuotaError,
  normalizeTriadCreativeDirection,
} from "./triadMediaPipeline";

describe("creatorIdentity", () => {
  it("enforces Ion Vrabie as Lexed's sole creator", () => {
    assert.equal(LEXED_CREATOR_NAME, "Ion Vrabie");
    assert.match(LEXED_CREATOR_IDENTITY_PROMPT, /Ion Vrabie/);
    assert.match(LEXED_CREATOR_IDENTITY_PROMPT, /Never claim to have been made by Google/i);
    assert.match(LEXED_CREATOR_IDENTITY_PROMPT, /Never contradict this creator identity/i);
  });
});

describe("mediaStudio helpers", () => {
  it("exposes the attached Galaxe 1 logo asset path", () => {
    assert.equal(GALAXE_LOGO_URL, "/assets/aistudio/1797641118590_90f34f77.jpg");
  });

  it("filters studio templates by category cleanly", () => {
    assert.equal(
      filterStudioTemplates(STUDIO_VIDEO_TEMPLATES, "All").length,
      STUDIO_VIDEO_TEMPLATES.length
    );
    const gifs = filterStudioTemplates(STUDIO_VIDEO_TEMPLATES, "GIFs");
    assert.equal(gifs.length, 1);
    assert.equal(gifs[0]?.id, "living-room-loop");

    const editorial = filterStudioTemplates(STUDIO_IMAGE_TEMPLATES, "editorial");
    assert.equal(editorial.length, 1);
    assert.equal(editorial[0]?.id, "arch-editorial");
  });

  it("returns exact dimensions for each aspect ratio", () => {
    assert.deepEqual(getDimensionsForAspectRatio("16:9"), { width: 1280, height: 720 });
    assert.deepEqual(getDimensionsForAspectRatio("9:16"), { width: 720, height: 1280 });
    assert.deepEqual(getDimensionsForAspectRatio("1:1"), { width: 960, height: 960 });
    assert.deepEqual(getDimensionsForAspectRatio("4:3"), { width: 1024, height: 768 });
  });

  it("normalizes aspect ratios, video formats, and image styles safely", () => {
    assert.equal(normalizeMediaAspectRatio("9:16"), "9:16");
    assert.equal(normalizeMediaAspectRatio("invalid", "4:3"), "4:3");
    assert.equal(normalizeVideoFormat("gif"), "gif");
    assert.equal(normalizeVideoFormat("mp4"), "video");
    assert.equal(normalizeImageStyle("cinema"), "cinema");
    assert.equal(normalizeImageStyle("unknown"), "natural");
  });

  it("builds the 4-stage contextual production step list", () => {
    const gifSteps = buildInitialMediaPipelineSteps("video", "gif", "neon mist drifting over rooftops");
    assert.deepEqual(
      gifSteps.map(s => s.id),
      ["tavily", "groq", "google", "master"]
    );
    assert.deepEqual(
      gifSteps.map(s => s.provider),
      ["Context Search", "Shot Direction", "Video Synthesis", "Reel Output"]
    );
    assert.match(gifSteps[3]!.label, /GIF/i);
    assert.match(gifSteps[0]!.detail ?? "", /neon mist drifting over rooftops/);

    const imageSteps = buildInitialMediaPipelineSteps("image", "video", "minimalist ceramic vase");
    assert.deepEqual(
      imageSteps.map(s => s.provider),
      ["Visual Grounding", "Prompt Direction", "Image Synthesis", "Asset Delivery"]
    );
    assert.match(imageSteps[0]!.detail ?? "", /minimalist ceramic vase/);
  });

  it("generates unbounded infinite-scroll studio suggestion batches across pages", () => {
    const p0 = generateStudioSuggestionBatch("video", "All", 0, 6);
    const p1 = generateStudioSuggestionBatch("video", "All", 1, 6);
    const p2 = generateStudioSuggestionBatch("video", "All", 2, 6);

    assert.equal(p0.length, 6);
    assert.equal(p1.length, 6);
    assert.equal(p2.length, 6);
    assert.equal(p0[0]?.id, "party-invite");

    const allIds = new Set([...p0, ...p1, ...p2].map(item => item.id));
    assert.equal(allIds.size, 18);

    const gifStream = generateStudioSuggestionBatch("video", "GIFs", 1, 4);
    assert.equal(gifStream.length, 4);
    assert.ok(gifStream.every(item => item.category === "GIFs"));

    const editorialImages = generateStudioSuggestionBatch("image", "Editorial", 0, 6);
    assert.ok(editorialImages.some(item => item.id === "arch-editorial"));

    for (const kind of ["video", "image"] as const) {
      for (let page = 0; page <= 3; page += 1) {
        const batch = generateStudioSuggestionBatch(kind, "All", page, 6);
        assert.equal(batch.length, 6);
        for (const item of batch) {
          assert.ok(
            typeof item.imageUrl === "string" &&
              item.imageUrl.startsWith("/assets/studio/") &&
              item.imageUrl.endsWith(".jpg"),
            `Expected local studio image for ${kind} page ${page} item ${item.id}, got ${item.imageUrl}`
          );
        }
      }
    }
  });
});

describe("triadMediaPipeline pure helpers", () => {
  it("extracts visual grounding notes and HTTPS sources from Tavily results", () => {
    const notes = extractTavilyVisualNotes({
      answer: "Warm golden-hour lighting creates depth on plaster walls.",
      results: [
        {
          title: "Cinema Lighting Guide",
          url: "https://example.com/lighting",
          content: "Use low side-key tungsten highlights with soft bounce fill.",
        },
        {
          title: "Ignored Insecure Source",
          url: "http://insecure.example.com/skip",
          content: "Second lighting note.",
        },
      ],
    });
    assert.equal(notes.used, true);
    assert.match(notes.summary, /Warm golden-hour lighting/);
    assert.equal(notes.snippets.length, 2);
    assert.equal(notes.sources.length, 1);
    assert.equal(notes.sources[0]?.url, "https://example.com/lighting");
  });

  it("composes a grounded image prompt with framing and style directives", () => {
    const grounding = extractTavilyVisualNotes({
      results: [
        {
          title: "Ref",
          url: "https://example.com/ref",
          content: "travertine stone reflection",
        },
      ],
    });
    const prompt = composeTriadImagePrompt(
      "quiet concrete pavilion",
      grounding,
      { refinedPrompt: "Minimalist travertine gallery at sunset" },
      "9:16",
      "editorial"
    );
    assert.match(prompt, /Minimalist travertine gallery at sunset/);
    assert.match(prompt, /vertical 9:16 framing/);
    assert.match(prompt, /magazine editorial photography/);
    assert.match(prompt, /travertine stone reflection/);
  });

  it("normalizes partial creative direction into a 3-shot storyboard and motion plan", () => {
    const dir = normalizeTriadCreativeDirection(
      {
        title: "Harbor Dawn",
        shots: [{ visualPrompt: "Aerial harbor mist at sunrise with glowing buoys", cameraMove: "crane-up" }],
      },
      "misty harbor at sunrise",
      "16:9",
      "cinema",
      "groq"
    );
    assert.equal(dir.directorProvider, "groq");
    assert.equal(dir.title, "Harbor Dawn");
    assert.equal(dir.shots.length, 3);
    assert.equal(dir.shots[0]?.cameraMove, "crane-up");
    assert.ok(dir.motionPlan.elements.length >= 2);
  });

  it("detects Google quota/billing/model errors accurately", () => {
    assert.equal(isGooglePaidOrQuotaError(new Error("429 RESOURCE_EXHAUSTED")), true);
    assert.equal(isGooglePaidOrQuotaError(new Error("Model NOT_FOUND 404")), true);
    assert.equal(isGooglePaidOrQuotaError(new Error("billing required for paid model")), true);
    assert.equal(isGooglePaidOrQuotaError(new Error("network socket hang up")), false);
  });
});
