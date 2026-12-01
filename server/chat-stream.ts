import type { Request, Response } from "express";
import { z } from "zod";
import { consumeTokens, listUserMemories } from "./db";
import { sdk } from "./_core/sdk";
import { streamLexedText } from "./providers";

export const maxDuration = 300;

const TOKEN_COST: Record<string, number> = { Low: 1, Medium: 2, High: 3, Max: 5, Extreme: 10 };
const inputSchema = z.object({
  prompt: z.string().min(1).max(12000),
  model: z.enum(["Jaer 4.5", "Jaer 4.8", "Nore 5.1", "Nore 5.2", "Maer 3.6", "Maer 4.3", "Soka 5.5"]),
  thinking: z.enum(["Low", "Medium", "High", "Max", "Extreme"]),
  tools: z.array(z.string()).max(5).default([]),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(500000) })).max(20).default([]),
});

type ChatEvent =
  | { type: "status"; text: string }
  | { type: "text"; text: string }
  | { type: "complete"; finishReason: string; continuable: boolean }
  | { type: "error"; message: string };

function isUnclosedMarkdownFence(text: string) {
  const fences = text.match(/^\s{0,3}(```+|~~~+)/gm) ?? [];
  return fences.length % 2 === 1;
}

function needsContinuation(text: string, finishReason: string, canvas: boolean) {
  if (finishReason === "MAX_TOKENS" || isUnclosedMarkdownFence(text)) return true;
  return canvas && /<(?:!doctype\b|html\b|head\b|body\b|main\b|div\b|canvas\b|svg\b)/i.test(text) && !/<\/html>\s*$/i.test(text);
}

export async function streamChat(req: Request, res: Response) {
  const user = await sdk.authenticateRequest(req).catch(() => null);
  if (!user) return res.status(401).json({ message: "Sign in to chat with Lexed." });
  const parsed = inputSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "The chat request is invalid or too large." });
  const input = parsed.data;
  const ownerEmail = process.env.LEXED_OWNER_EMAIL?.trim().toLowerCase();
  const owner = Boolean(ownerEmail && user.email?.toLowerCase() === ownerEmail);
  const cost = TOKEN_COST[input.thinking];
  const debit = await consumeTokens(user.id, cost, owner);
  if (!debit) return res.status(403).json({ message: `Not enough tokens for ${input.thinking} mode. You need ${cost} tokens.` });

  res.status(200).set({
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.flushHeaders?.();
  let disconnected = false;
  const canWrite = () => !disconnected && !res.writableEnded && !res.destroyed;
  const send = (event: ChatEvent) => { if (canWrite()) res.write(`data: ${JSON.stringify(event)}\n\n`); };
  const handleClose = () => { if (!res.writableEnded) disconnected = true; };
  res.on("close", handleClose);
  const heartbeat = setInterval(() => send({ type: "status", text: "Refining pass 2..." }), 3000);
  heartbeat.unref?.();

  try {
    const memories = await listUserMemories(user.id);
    const system = `You are Lexed, a lucid and concise AI assistant. The user selected the custom engine alias ${input.model} and ${input.thinking} thinking mode. Never rename yourself. Respond with useful Markdown and do not mention hidden orchestration. The following are user-approved persistent memories. Use them only when relevant, and never claim to remember anything outside this list:\n${memories.length ? memories.map(memory => `- ${memory.content}`).join("\n") : "(no saved memories)"}`;
    let completeText = "";
    const result = await streamLexedText({
      ownerUserId: user.id,
      alias: input.model,
      maxTokens: 1400,
      thinking: input.thinking,
      messages: [{ role: "system", content: system }, ...input.history, { role: "user", content: input.prompt }],
    }, {
      onText: text => { completeText += text; send({ type: "text", text }); },
      onStatus: text => send({ type: "status", text }),
    });
    const continuable = needsContinuation(completeText || result.text, result.finishReason, input.tools.includes("canvas"));
    send({ type: "complete", finishReason: result.finishReason, continuable });
  } catch (error) {
    console.warn("[Lexed] Stream generation unavailable:", error instanceof Error ? error.message : "unknown error");
    send({ type: "error", message: error instanceof Error ? error.message : "Lexed could not complete that turn." });
  } finally {
    clearInterval(heartbeat);
    res.off("close", handleClose);
    if (!res.writableEnded) res.end();
  }
}
