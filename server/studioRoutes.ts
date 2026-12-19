import type { Request, Response } from "express";
import { enforceAndConsumeAccess } from "./access-guard";
import {
  buildLayersZipBuffer,
  executeStudioRunPipeline,
  mapStudioHttpError,
  runStage2TavilyVisualSearch,
} from "./aiStudioEngine";
import { getTokenSnapshot } from "./db";
import type { StudioPipelineStage, StudioRunRequestInput } from "../shared/aiStudio";

/**
 * POST /api/studio/search
 * Proxy for Stage 2 Tavily visual & reference search (`include_images: true`).
 */
export async function handleStudioSearch(req: Request, res: Response) {
  const body = (req.body ?? {}) as { query?: unknown; searchDepth?: unknown };
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query || query.length > 400) {
    return res.status(400).json({ message: "Provide a search query (1–400 characters)." });
  }
  const searchDepth = body.searchDepth === "advanced" ? "advanced" : "basic";
  try {
    const result = await runStage2TavilyVisualSearch([query], searchDepth);
    return res.json(result);
  } catch (error) {
    return res.status(502).json({
      message: error instanceof Error ? error.message : "Visual search failed.",
    });
  }
}

/**
 * POST /api/studio/layers-zip
 * Packages decomposed layer PNGs (`layer_0.png .. layer_n.png` + `manifest.json`) into a downloadable ZIP archive.
 */
export async function handleStudioLayersZip(req: Request, res: Response) {
  const body = (req.body ?? {}) as {
    layers?: Array<{ name?: string; dataUrl?: string }>;
  };
  const layers = Array.isArray(body.layers) ? body.layers : [];
  if (!layers.length || layers.length > 16) {
    return res.status(400).json({ message: "Provide 1–16 layer assets to export." });
  }

  const zipFiles: Array<{ name: string; data: Buffer }> = [];
  const manifest: Array<{ index: number; filename: string; name: string }> = [];

  for (let i = 0; i < layers.length; i += 1) {
    const item = layers[i];
    const dataUrl = typeof item?.dataUrl === "string" ? item.dataUrl : "";
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx < 0) continue;
    const b64 = dataUrl.slice(commaIdx + 1);
    const filename = `layer_${i}.png`;
    zipFiles.push({
      name: filename,
      data: Buffer.from(b64, "base64"),
    });
    manifest.push({
      index: i,
      filename,
      name: typeof item?.name === "string" && item.name.trim() ? item.name.trim() : `layer_${i}`,
    });
  }

  if (!zipFiles.length) {
    return res.status(400).json({ message: "No valid PNG layer bytes provided." });
  }

  zipFiles.push({
    name: "manifest.json",
    data: Buffer.from(JSON.stringify({ layers: manifest }, null, 2), "utf8"),
  });

  const zipBuffer = buildLayersZipBuffer(zipFiles);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="galaxe-studio-layers.zip"');
  return res.send(zipBuffer);
}

/**
 * POST /api/studio/run
 * Executes the 5-stage Studio workflow or validates & returns Dry-Run payloads.
 * Supports SSE streaming when `?stream=1` or `stream: true` is sent.
 */
export async function handleStudioRun(req: Request, res: Response) {
  const input = (req.body ?? {}) as StudioRunRequestInput & { stream?: boolean };
  const wantsStream =
    req.query.stream === "1" ||
    Boolean(input.stream) ||
    req.headers.accept?.includes("text/event-stream");

  // Dry-run inspection skips token consumption & paid image generation
  if (input.dryRun) {
    try {
      const result = await executeStudioRunPipeline(input);
      return res.json(result);
    } catch (error) {
      const mapped = mapStudioHttpError(error);
      return res.status(mapped.status).json({
        code: mapped.code,
        message: mapped.message,
      });
    }
  }

  const tokenCost = input.resolution === "8K" ? 6 : input.resolution === "4K" ? 4 : 3;
  const grant = await enforceAndConsumeAccess(req, res, {
    feature: "image",
    tokenCost,
    insufficientTokensMessage: "Not enough tokens for Studio image generation.",
  });
  if (!grant.allowed) return;
  const owner = grant.access.isOwner;

  if (wantsStream) {
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    let closed = false;
    req.on("close", () => {
      closed = true;
    });

    const emit = (payload: Record<string, unknown>) => {
      if (closed || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const result = await executeStudioRunPipeline(input, (stage: StudioPipelineStage) => {
        emit({ type: "stage", stage });
      });
      emit({
        type: "complete",
        result,
        balance: owner ? null : grant.balance,
      });
    } catch (error) {
      await grant.refund();
      const refunded = grant.access.isSignedIn
        ? await getTokenSnapshot(grant.access.actor.id, owner).catch(() => null)
        : null;
      const mapped = mapStudioHttpError(error);
      emit({
        type: "error",
        code: mapped.code,
        message: mapped.message,
        refunded: true,
        balance: !grant.access.isSignedIn || owner ? null : refunded?.balance ?? grant.balance,
      });
    } finally {
      if (!res.writableEnded) res.end();
    }
    return;
  }

  try {
    const result = await executeStudioRunPipeline(input);
    return res.json({
      ...result,
      balance: owner ? null : grant.balance,
    });
  } catch (error) {
    await grant.refund();
    const refunded = grant.access.isSignedIn
      ? await getTokenSnapshot(grant.access.actor.id, owner).catch(() => null)
      : null;
    const mapped = mapStudioHttpError(error);
    return res.status(mapped.status).json({
      code: mapped.code,
      message: mapped.message,
      refunded: true,
      balance: !grant.access.isSignedIn || owner ? null : refunded?.balance ?? grant.balance,
    });
  }
}
