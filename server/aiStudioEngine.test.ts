import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import {
  STUDIO_MAX_REFERENCE_IMAGES,
  buildInitialFiveStagePipeline,
  detectUpscaleSourceTier,
  estimateStudioCostUsd,
  normalizeStudioThinkingLevel,
  validateStudioRunRequest,
} from "../shared/aiStudio";
import {
  buildLayersZipBuffer,
  buildNanoBananaInteractionParams,
  createStudioBetaGoogleClient,
  extractInteractionStepsMedia,
  inspectImageBufferMetadata,
  mapStudioHttpError,
  redactPayloadForInspector,
} from "./aiStudioEngine";

function buildTestPngBuffer(options: {
  width: number;
  height: number;
  colorType: 2 | 6; // 2 = RGB, 6 = RGBA
  rgbaFill?: [number, number, number, number];
  pixelOverrides?: Array<{ x: number; y: number; rgba: [number, number, number, number] }>;
}): Buffer {
  const { width, height, colorType } = options;
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = Buffer.alloc(height * (stride + 1), 0);
  const fill = options.rgbaFill ?? [20, 20, 24, 255];

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const idx = rowStart + 1 + x * channels;
      raw[idx] = fill[0];
      raw[idx + 1] = fill[1];
      raw[idx + 2] = fill[2];
      if (channels === 4) raw[idx + 3] = fill[3];
    }
  }

  for (const ov of options.pixelOverrides ?? []) {
    const idx = ov.y * (stride + 1) + 1 + ov.x * channels;
    raw[idx] = ov.rgba[0];
    raw[idx + 1] = ov.rgba[1];
    raw[idx + 2] = ov.rgba[2];
    if (channels === 4) raw[idx + 3] = ov.rgba[3];
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw);

  const makeChunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crcBuf = Buffer.alloc(4); // test helper doesn't require strict CRC for inspectImageBufferMetadata
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("aiStudio shared validation & cost helpers", () => {
  it("normalizes thinking levels and rejects legacy low/xhigh aliases", () => {
    assert.equal(normalizeStudioThinkingLevel("minimal"), "minimal");
    assert.equal(normalizeStudioThinkingLevel("medium"), "medium");
    assert.equal(normalizeStudioThinkingLevel("high"), "high");
    assert.equal(normalizeStudioThinkingLevel("low"), "minimal");
    assert.equal(normalizeStudioThinkingLevel("xhigh"), "high");
  });

  it("rejects image/jpeg on transparent_cutout and enforces transparent background", () => {
    const invalid = validateStudioRunRequest({
      mode: "transparent_cutout",
      prompt: "silver camera floating",
      outputMimeType: "image/jpeg",
    });
    assert.equal(invalid.ok, false);
    assert.match(invalid.errors.join(" "), /image\/jpeg/i);

    const valid = validateStudioRunRequest({
      mode: "transparent_cutout",
      prompt: "silver camera floating",
      outputMimeType: "image/png",
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.effectiveMimeType, "image/png");
    assert.equal(valid.backgroundMode, "transparent");
  });

  it("clears previous_interaction_id when switching models or entering svg_layer", () => {
    const modelSwitch = validateStudioRunRequest({
      mode: "generate",
      prompt: "add warm rim light",
      model: "gemini-nano-banana-3",
      previousInteractionId: "int-123",
      previousInteractionModel: "gemini-nano-banana-2.1",
    });
    assert.equal(modelSwitch.ok, true);
    assert.equal(modelSwitch.effectivePreviousInteractionId, undefined);
    assert.match(modelSwitch.sessionResetReason ?? "", /model switched/i);

    const svgTurn = validateStudioRunRequest({
      mode: "svg_layer",
      prompt: "geometric espresso machine icon",
      previousInteractionId: "int-123",
      previousInteractionModel: "gemini-nano-banana-3",
    });
    assert.equal(svgTurn.ok, true);
    assert.equal(svgTurn.effectivePreviousInteractionId, undefined);
    assert.equal(svgTurn.allowWebTools, false);
    assert.equal(svgTurn.effectiveMimeType, "image/svg+xml");
  });

  it("forces high thinking and leaves background unset in layer_split", () => {
    const layerValidation = validateStudioRunRequest({
      mode: "layer_split",
      prompt: "luxury watch exploded view",
      thinkingLevel: "minimal",
    });
    assert.equal(layerValidation.ok, true);
    assert.equal(layerValidation.effectiveThinkingLevel, "high");
    assert.equal(layerValidation.backgroundMode, undefined);
  });

  it("enforces strict mask_edit pre-flight guards", () => {
    const tooSmall = validateStudioRunRequest({
      mode: "mask_edit",
      prompt: "replace mug with glass",
      baseImage: { mimeType: "image/png", data: "abc", width: 256, height: 256, hasAlpha: false },
      maskImage: { mimeType: "image/png", data: "def", width: 256, height: 256, hasWhitePixels: true },
    });
    assert.equal(tooSmall.ok, false);
    assert.match(tooSmall.errors.join(" "), /512x512/);

    const alphaBase = validateStudioRunRequest({
      mode: "mask_edit",
      prompt: "replace sky",
      baseImage: { mimeType: "image/png", data: "abc", width: 1024, height: 1024, hasAlpha: true },
      maskImage: { mimeType: "image/png", data: "def", width: 1024, height: 1024, hasWhitePixels: true },
    });
    assert.equal(alphaBase.ok, false);
    assert.match(alphaBase.errors.join(" "), /opaque base image/i);

    const blankMask = validateStudioRunRequest({
      mode: "mask_edit",
      prompt: "replace sky",
      baseImage: { mimeType: "image/png", data: "abc", width: 1024, height: 1024, hasAlpha: false },
      maskImage: { mimeType: "image/png", data: "def", width: 1024, height: 1024, hasWhitePixels: false },
    });
    assert.equal(blankMask.ok, false);
    assert.match(blankMask.errors.join(" "), /blank/i);

    const dimMismatch = validateStudioRunRequest({
      mode: "mask_edit",
      prompt: "replace sky",
      baseImage: { mimeType: "image/png", data: "abc", width: 1024, height: 1024, hasAlpha: false },
      maskImage: { mimeType: "image/png", data: "def", width: 512, height: 512, hasWhitePixels: true },
    });
    assert.equal(dimMismatch.ok, false);
    assert.match(dimMismatch.errors.join(" "), /must match base image/i);

    const validMask = validateStudioRunRequest({
      mode: "mask_edit",
      prompt: "replace sky with aurora",
      baseImage: { mimeType: "image/png", data: "abc", width: 1024, height: 1024, hasAlpha: false },
      maskImage: { mimeType: "image/png", data: "def", width: 1024, height: 1024, hasWhitePixels: true },
    });
    assert.equal(validMask.ok, true);
  });

  it("chains 1K -> 2K -> 8K automatically in upscale mode and enforces 14-image max", () => {
    assert.equal(detectUpscaleSourceTier(1024, 1024), "1K");
    assert.equal(detectUpscaleSourceTier(2048, 2048), "2K+");

    const upscale1Kto8K = validateStudioRunRequest({
      mode: "upscale",
      resolution: "8K",
      aspectRatio: "16:9",
      baseImage: { mimeType: "image/png", data: "abc", width: 1024, height: 768 },
    });
    assert.equal(upscale1Kto8K.ok, true);
    assert.deepEqual(upscale1Kto8K.upscaleSteps, ["2K", "8K"]);
    assert.equal(upscale1Kto8K.effectiveAspectRatio, undefined);
    assert.equal(upscale1Kto8K.allowWebTools, false);

    const tooManyRefs = validateStudioRunRequest({
      mode: "generate",
      prompt: "moodboard collage",
      uploadedReferences: Array.from({ length: STUDIO_MAX_REFERENCE_IMAGES + 1 }, (_, i) => ({
        id: `ref-${i}`,
        mimeType: "image/png",
        data: "abc",
      })),
    });
    assert.equal(tooManyRefs.ok, false);
    assert.match(tooManyRefs.errors.join(" "), /14-image limit/);
  });

  it("estimates studio costs and builds 5 contextual pipeline stages", () => {
    const est = estimateStudioCostUsd({
      mode: "upscale",
      resolution: "8K",
      searchDepth: "basic",
      upscaleStepsCount: 2,
    });
    assert.equal(est.breakdown.tavilyGroundingUsd, 0);
    assert.equal(est.breakdown.promptDirectorUsd, 0);
    assert.ok(est.totalUsd > 0.35);

    const stages = buildInitialFiveStagePipeline("generate", "cyberpunk botanical greenhouse", {
      resolution: "4K",
      aspectRatio: "16:9",
      searchDepth: "advanced",
    });
    assert.equal(stages.length, 5);
    assert.match(stages[0]!.context, /4K/);
    assert.match(stages[1]!.context, /cyberpunk botanical greenhouse/);
  });
});

describe("aiStudioEngine binary & v1beta Interactions builders", () => {
  it("inspects RGBA PNG buffers without falsely flagging opaque canvases as transparent", () => {
    const opaqueRgbaPng = buildTestPngBuffer({
      width: 4,
      height: 4,
      colorType: 6,
      rgbaFill: [12, 12, 14, 255],
    });
    const opaqueMeta = inspectImageBufferMetadata(opaqueRgbaPng, "image/png");
    assert.equal(opaqueMeta.width, 4);
    assert.equal(opaqueMeta.height, 4);
    assert.equal(opaqueMeta.hasAlphaChannel, true);
    assert.equal(opaqueMeta.hasTransparentPixels, false);
    assert.equal(opaqueMeta.hasWhitePixels, false);

    const transparentPng = buildTestPngBuffer({
      width: 4,
      height: 4,
      colorType: 6,
      rgbaFill: [12, 12, 14, 255],
      pixelOverrides: [{ x: 1, y: 1, rgba: [255, 255, 255, 0] }],
    });
    const transMeta = inspectImageBufferMetadata(transparentPng, "image/png");
    assert.equal(transMeta.hasTransparentPixels, true);
    assert.equal(transMeta.hasWhitePixels, true);
  });

  it("builds valid ZIP archives with PK headers for split layers", () => {
    const zip = buildLayersZipBuffer([
      { name: "00_background.png", data: Buffer.from("png0") },
      { name: "01_subject.png", data: Buffer.from("png1") },
    ]);
    // Starts with PK\x03\x04 local file header
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    assert.ok(zip.includes(Buffer.from("00_background.png")));
    assert.ok(zip.includes(Buffer.from("01_subject.png")));
    // Ends with EOCD signature 0x06054b50
    assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  });

  it("builds v1beta Interactions payloads with response_format arrays and zero legacy fields", () => {
    const vMask = validateStudioRunRequest({
      mode: "mask_edit",
      prompt: "replace wristwatch with vintage gold diver",
      aspectRatio: "4:3",
      resolution: "2K",
      baseImage: { mimeType: "image/png", data: "BASE_B64", width: 1024, height: 768, hasAlpha: false },
      maskImage: { mimeType: "image/png", data: "MASK_B64", width: 1024, height: 768, hasWhitePixels: true },
    });
    const maskPayload = buildNanoBananaInteractionParams({
      validation: vMask,
      compiledPrompt: "Seamless inpaint replacement.",
      referenceImages: [
        { mimeType: "image/png", data: "BASE_B64", referenceType: "base_image" },
        { mimeType: "image/png", data: "MASK_B64", referenceType: "mask" },
      ],
    });
    assert.equal(Array.isArray(maskPayload.response_format), true);
    assert.equal(maskPayload.response_format[0]?.type, "image");
    assert.equal(maskPayload.response_format[0]?.aspect_ratio, "4:3");
    assert.equal(maskPayload.tools, undefined);
    const inputArr = maskPayload.input as Array<Record<string, unknown>>;
    assert.equal((inputArr[0]?.annotations as Array<Record<string, unknown>>)?.[0]?.reference_type, "base_image");
    assert.equal((inputArr[1]?.annotations as Array<Record<string, unknown>>)?.[0]?.reference_type, "mask");

    const redacted = redactPayloadForInspector(maskPayload);
    const redactedInputs = redacted.input as Array<Record<string, unknown>>;
    assert.match(String(redactedInputs[0]?.data), /<base64 \d+ KB>/);

    const vUpscale = validateStudioRunRequest({
      mode: "upscale",
      resolution: "8K",
      baseImage: { mimeType: "image/png", data: "SRC_B64", width: 1024, height: 1024 },
    });
    const upPayload = buildNanoBananaInteractionParams({
      validation: vUpscale,
      compiledPrompt: "should never appear",
      referenceImages: [],
      upscaleTargetResolution: "8K",
      upscaleSourceImage: { mimeType: "image/png", data: "SRC_B64" },
    });
    assert.equal((upPayload.generation_config as Record<string, Record<string, unknown>>)?.image_config?.task, "upscale");
    assert.equal(upPayload.response_format[0]?.aspect_ratio, undefined);
    assert.equal((upPayload.input as Array<unknown>).length, 1);

    const vSvg = validateStudioRunRequest({
      mode: "svg_layer",
      prompt: "monochrome orbital knot logo",
    });
    const svgPayload = buildNanoBananaInteractionParams({
      validation: vSvg,
      compiledPrompt: "Clean vector knot.",
      referenceImages: [],
    });
    assert.equal((svgPayload.generation_config as Record<string, Record<string, unknown>>)?.image_config?.task, "svg_layering");
    assert.equal(svgPayload.store, false);
  });

  it("extracts images and inline SVG strictly from interaction.steps while skipping thought steps", () => {
    const mockInteraction = {
      id: "int-v1beta-99",
      steps: [
        {
          type: "thought",
          content: [{ type: "image", mime_type: "image/png", data: "THOUGHT_SHOULD_SKIP" }],
        },
        {
          type: "google_search_call",
          content: [{ type: "text", text: "searching web..." }],
        },
        {
          type: "model_output",
          content: [
            { type: "image", mime_type: "image/png", data: "LAYER_0_B64" },
            { type: "image", mime_type: "image/png", data: "LAYER_1_B64" },
            { type: "text", text: 'Here is your SVG:\n<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>' },
          ],
        },
      ],
    };

    const extracted = extractInteractionStepsMedia(mockInteraction);
    assert.equal(extracted.interactionId, "int-v1beta-99");
    assert.equal(extracted.images.length, 3);
    assert.equal(extracted.images[0]?.data, "LAYER_0_B64");
    assert.equal(extracted.images[1]?.data, "LAYER_1_B64");
    assert.equal(extracted.images[2]?.mimeType, "image/svg+xml");
    assert.match(extracted.images[2]?.svgText ?? "", /<circle cx="50"/);
  });

  it("maps HTTP 400, 402, 429, and 524 upstream errors cleanly", () => {
    assert.equal(mapStudioHttpError(new Error("HTTP 402 billing required")).status, 402);
    assert.equal(mapStudioHttpError(new Error("429 RESOURCE_EXHAUSTED")).status, 429);
    assert.equal(mapStudioHttpError(new Error("upstream 524 timeout")).status, 524);
    assert.equal(mapStudioHttpError(new Error("400 INVALID_ARGUMENT")).status, 400);
  });

  it("configures GoogleGenAI v1beta beta client cleanly", () => {
    const client = createStudioBetaGoogleClient("test-key-not-real");
    assert.ok(client);
    assert.ok(client.interactions);
  });
});
