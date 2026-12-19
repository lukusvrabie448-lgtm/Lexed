import dotenv from "dotenv";
dotenv.config({ override: true });
import express from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { startEmailQueueWorker } from "../email/queue";
import { streamResearch } from "../research";
import { handleConfirmAction, streamChat } from "../chat-stream";
import { receiveCanvasBrowserResult } from "../agent-browser-bridge";
import { receiveAgentTakeoverComplete } from "../agentTakeover";
import { generateMedia, streamGenerateMedia } from "../media";
import {
  handleStudioLayersZip,
  handleStudioRun,
  handleStudioSearch,
} from "../studioRoutes";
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
import { attachLiveWebSocketServer } from "../live-ws";
import {
  handleCreateBillingPortalSession,
  handleCreateCheckoutSession,
  handleCreateSetupSession,
  handleCreateTokenPackCheckout,
  handleListStripePaymentMethods,
  handleStripeWebhook,
  handleVerifyCheckoutSession,
  handleVerifySetupSession,
  handleVerifyTokenPackCheckout,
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
  app.use(
    express.json({
      limit: "50mb",
      verify: (req, _res, buf) => {
        if ((req as express.Request).originalUrl?.startsWith("/api/webhooks/email-events")) {
          (req as express.Request & { rawBody?: string }).rawBody = buf.toString("utf8");
        }
      },
    })
  );
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.post("/api/stripe/checkout", handleCreateCheckoutSession);
  app.post("/api/stripe/verify-session", handleVerifyCheckoutSession);
  app.post("/api/stripe/token-pack-checkout", handleCreateTokenPackCheckout);
  app.post("/api/stripe/verify-token-pack", handleVerifyTokenPackCheckout);
  app.post("/api/stripe/setup-session", handleCreateSetupSession);
  app.post("/api/stripe/verify-setup", handleVerifySetupSession);
  app.get("/api/stripe/payment-methods", handleListStripePaymentMethods);
  app.post("/api/stripe/portal", handleCreateBillingPortalSession);
  app.get("/api/share/:id", async (req, res) => {
    const share = await getPublicLinkById(req.params.id);
    if (!share) return res.status(404).json({ message: "This public link does not exist or has been deleted." });
    return res.status(200).json(share);
  });
  app.post("/api/research/stream", streamResearch);
  app.post("/api/chat", streamChat);
  app.post("/api/chat/stream", streamChat);
  app.post("/api/chat/confirm-action", handleConfirmAction);
  app.post("/api/chat/agent-result", receiveCanvasBrowserResult);
  app.post("/api/chat/agent-takeover", receiveAgentTakeoverComplete);
  app.post("/api/code/stream", streamLexedCode);
  app.post("/api/code/autofix", autoFixLexedCode);
  app.post("/api/media/generate", generateMedia);
  app.post("/api/media/stream", streamGenerateMedia);
  app.post("/api/studio/run", handleStudioRun);
  app.post("/api/studio/search", handleStudioSearch);
  app.post("/api/studio/layers-zip", handleStudioLayersZip);
  app.get("/api/media/asset/:id", serveVisualAsset);
  app.get("/api/speech/voices", listVoices);
  app.post("/api/speech/synthesize", synthesizeSpeech);
  app.post("/api/speech/transcribe", transcribeSpeech);
  app.post("/api/live/tavus/session", createTavusLiveSession);
  app.post("/api/live/tavus/end", endTavusLiveSession);
  attachLiveWebSocketServer(server);
  registerOAuthRoutes(app);
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );

  app.use("/api", (_req, res) => {
    res.status(404).json({
      error: {
        json: {
          message: "API route not found.",
          code: -32004,
          data: { code: "NOT_FOUND", httpStatus: 404 },
        },
      },
    });
  });

  app.use(
    "/api",
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (res.headersSent) return;
      const status =
        typeof (err as { status?: unknown })?.status === "number"
          ? ((err as { status: number }).status)
          : 500;
      const message =
        err instanceof Error && err.message
          ? err.message
          : "Internal API error.";
      res.status(status).json({
        error: {
          json: {
            message,
            code: -32603,
            data: { code: "INTERNAL_SERVER_ERROR", httpStatus: status },
          },
        },
      });
    }
  );

  if (process.env.NODE_ENV === "production" || process.env.LEXED_SERVE_STATIC === "1") {
    serveStatic(app);
  } else {
    const viteRouter = express.Router();
    const viteReadyPromise = setupVite(viteRouter, server);
    viteReadyPromise.catch(error => {
      console.error("Vite middleware failed:", error);
      process.exit(1);
    });
    app.use(async (req, res, next) => {
      const url = req.originalUrl || req.url || "";
      if (url.startsWith("/api/") || url === "/api") {
        return res.status(404).json({ message: "API route not found." });
      }
      try {
        await viteReadyPromise;
        next();
      } catch (err) {
        next(err);
      }
    });
    app.use(viteRouter);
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
    startEmailQueueWorker(10_000);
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
