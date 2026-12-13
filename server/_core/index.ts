import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { streamResearch } from "../research";
import { streamChat } from "../chat-stream";
import { receiveCanvasBrowserResult } from "../agent-browser-bridge";
import { generateMedia } from "../media";
import { serveVisualAsset } from "../visual-assets";
import {
  createTavusLiveSession,
  endTavusLiveSession,
  listVoices,
  synthesizeSpeech,
  transcribeSpeech,
} from "../speech";
import { autoFixLexedCode, streamLexedCode } from "../lexed-code";
import { getPublicLinkById } from "../db";
import {
  handleCreateBillingPortalSession,
  handleCreateCheckoutSession,
  handleStripeWebhook,
  handleVerifyCheckoutSession,
} from "../stripe";

export async function startServer() {
  const app = express();
  const server = createServer(app);
  server.timeout = 0;
  server.requestTimeout = 0;
  app.post(
    "/api/stripe/webhook",
    express.raw({ type: "application/json" }),
    handleStripeWebhook
  );
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.post("/api/stripe/checkout", handleCreateCheckoutSession);
  app.post("/api/stripe/verify-session", handleVerifyCheckoutSession);
  app.post("/api/stripe/portal", handleCreateBillingPortalSession);
  app.get("/api/share/:id", async (req, res) => {
    const share = await getPublicLinkById(req.params.id);
    if (!share) return res.status(404).json({ message: "This public link does not exist or has been deleted." });
    return res.status(200).json(share);
  });
  app.post("/api/research/stream", streamResearch);
  app.post("/api/chat", streamChat);
  app.post("/api/chat/stream", streamChat);
  app.post("/api/chat/agent-result", receiveCanvasBrowserResult);
  app.post("/api/code/stream", streamLexedCode);
  app.post("/api/code/autofix", autoFixLexedCode);
  app.post("/api/media/generate", generateMedia);
  app.get("/api/media/asset/:id", serveVisualAsset);
  app.get("/api/speech/voices", listVoices);
  app.post("/api/speech/synthesize", synthesizeSpeech);
  app.post("/api/speech/transcribe", transcribeSpeech);
  app.post("/api/live/tavus/session", createTavusLiveSession);
  app.post("/api/live/tavus/end", endTavusLiveSession);
  registerOAuthRoutes(app);
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );

  if (process.env.NODE_ENV === "production" || process.env.LEXED_SERVE_STATIC === "1") {
    serveStatic(app);
  } else {
    await setupVite(app, server);
  }

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid PORT");
  }
  server.on("error", error => {
    console.error("Server failed:", error.message);
    process.exit(1);
  });
  server.listen(port, "0.0.0.0", () => {
    console.log(`Server listening on port ${port}`);
  });
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("server/_core/index.ts")
) {
  startServer().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
