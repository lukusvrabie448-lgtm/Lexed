import type { IncomingMessage, Server as HttpServer } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import {
  Behavior,
  Modality,
  type LiveServerMessage,
  type Session,
} from "@google/genai";
import { createLiveAiClient } from "./google-clients";
import { getGeminiKeyPool, markGeminiApiKeyInvalid } from "./runtime-keys";
import { sdk } from "./_core/sdk";
import { isOwnerEmail } from "./_core/owner";
import { LEXED_CREATOR_IDENTITY_PROMPT } from "../shared/creatorIdentity";
import {
  consumeTokens,
  getUsageAndWalletSnapshot,
  getUserPlanStatus,
  getUserSettings,
  listUserMemories,
  listUserSkills,
} from "./db";
import { resolveVoiceProfile } from "../shared/voices";
import { searchFreeWeb } from "./webSearchFree";
import { calculateTurnTokenCost } from "../shared/tokenEconomy";
import { normalizeSkillSlug } from "../shared/skills";

type ClientLiveMsg =
  | {
      type: "setup";
      voiceId?: string;
      voiceTone?: string;
      skillId?: string;
      skillSlug?: string;
      crossChatMemory?: string;
      model?: string;
    }
  | {
      type: "realtimeInput";
      audio?: { mimeType: string; data: string };
      video?: { mimeType: string; data: string };
      text?: string;
      activityStart?: boolean;
      activityEnd?: boolean;
      audioStreamEnd?: boolean;
    }
  | {
      type: "clientContent";
      text: string;
      turnComplete?: boolean;
    }
  | {
      type: "high_res_snapshot";
      callId: string;
      mimeType: string;
      data: string;
      width?: number;
      height?: number;
    };

type BufferedFrame = {
  seq: number;
  kind: "realtimeInput" | "clientContent";
  payload: ClientLiveMsg;
};

const LIVE_WS_PATH = "/api/live/ws";
const MAX_RING_BUFFER = 48;
const LIVE_TOKEN_INTERVAL_MS = 30_000;

export function attachLiveWebSocketServer(httpServer: HttpServer) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req: IncomingMessage, socket, head) => {
    const rawUrl = req.url || "";
    const pathname = rawUrl.split("?")[0];
    if (pathname !== LIVE_WS_PATH) {
      return;
    }

    wss.handleUpgrade(req, socket, head, ws => {
      void handleLiveClientConnection(ws, req);
    });
  });

  return wss;
}

function sendJson(ws: WebSocket, data: unknown) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

async function handleLiveClientConnection(ws: WebSocket, req: IncomingMessage) {
  // Enforce authenticated session — guests may NOT use Live voice/vision.
  const user = await sdk.authenticateRequest(req as any).catch(() => null);
  if (!user) {
    sendJson(ws, {
      type: "error",
      code: "SIGN_IN_REQUIRED",
      message: "Sign in to use Lexed Live voice and camera/screen vision.",
    });
    ws.close(4401, "Sign in required");
    return;
  }
  const authedUser = user;

  const geminiPool = getGeminiKeyPool();
  if (geminiPool.length === 0) {
    sendJson(ws, {
      type: "error",
      code: "LIVE_UNAVAILABLE",
      message: "Gemini Live API key is not configured on the server.",
    });
    ws.close(4503, "Live provider unconfigured");
    return;
  }

  const ownerFlag = isOwnerEmail(user.email);
  const plan = await getUserPlanStatus(user.id, ownerFlag);
  const initialCost = calculateTurnTokenCost({
    model: "Soka 5.5",
    thinking: "Low",
    feature: "live",
    liveWithVideo: false,
  }).total;
  const initialDebit = await consumeTokens(user.id, initialCost, ownerFlag);
  if (!initialDebit) {
    sendJson(ws, {
      type: "error",
      code: "INSUFFICIENT_TOKENS",
      message: "Not enough tokens to start a Live session. Open the token menu to top up.",
    });
    ws.close(4402, "Insufficient tokens");
    return;
  }

  const urlObj = new URL(req.url || LIVE_WS_PATH, "http://localhost");
  let setupVoiceId = urlObj.searchParams.get("voiceId") || "";
  let setupVoiceTone = urlObj.searchParams.get("voiceTone") || "";
  let setupSkillId = urlObj.searchParams.get("skillId") || "";
  let setupSkillSlug = urlObj.searchParams.get("skillSlug") || "";
  let setupCrossChat = urlObj.searchParams.get("crossChatMemory") || "";

  let closed = false;
  let setupCompleted = false;
  let activeSession: Session | null = null;
  let activeKeyIndex = 0;
  let resumptionHandle: string | undefined;
  let reconnecting = false;
  let seqCounter = 0;
  let hasActiveVideoFrames = false;
  let pendingHighResResolvers = new Map<
    string,
    { resolve: (frame: { data: string; mimeType: string } | null) => void; timer: NodeJS.Timeout }
  >();

  const ringBuffer: BufferedFrame[] = [];
  const pushRingBuffer = (kind: BufferedFrame["kind"], payload: ClientLiveMsg) => {
    seqCounter += 1;
    ringBuffer.push({ seq: seqCounter, kind, payload });
    if (ringBuffer.length > MAX_RING_BUFFER) {
      ringBuffer.splice(0, ringBuffer.length - MAX_RING_BUFFER);
    }
  };

  sendJson(ws, {
    type: "usage",
    usage: initialDebit.usage,
    planTier: plan.planTier,
  });

  // Periodic live token meter (burns more when streaming camera/screen frames)
  const billingTimer = setInterval(() => {
    if (closed) return;
    const periodCost = calculateTurnTokenCost({
      model: "Soka 5.5",
      thinking: "Low",
      feature: "live",
      liveWithVideo: hasActiveVideoFrames,
    }).total;
    hasActiveVideoFrames = false;

    void consumeTokens(user.id, periodCost, ownerFlag).then(debit => {
      if (!debit) {
        sendJson(ws, {
          type: "error",
          code: "INSUFFICIENT_TOKENS",
          message: "Tokens ran out during this Live session. Open Tokens to top up.",
        });
        ws.close(4402, "Out of tokens");
        return;
      }
      sendJson(ws, { type: "usage", usage: debit.usage });
    });
  }, LIVE_TOKEN_INTERVAL_MS);
  billingTimer.unref?.();

  async function buildSystemInstructionText(): Promise<{
    systemText: string;
    prebuiltVoice: string;
  }> {
    const [settings, memories, skills] = await Promise.all([
      getUserSettings(authedUser.id),
      listUserMemories(authedUser.id),
      listUserSkills(authedUser.id),
    ]);
    const voiceProfile = resolveVoiceProfile(setupVoiceId || settings.voiceId);
    const activeTone = setupVoiceTone || settings.voiceTone || voiceProfile.toneStyle;
    const requestedSlug = setupSkillSlug ? normalizeSkillSlug(setupSkillSlug) : "";
    const activeSkill =
      (setupSkillId ? skills.find(s => s.id === setupSkillId) : undefined) ||
      (requestedSlug ? skills.find(s => normalizeSkillSlug(s.slug) === requestedSlug) : undefined) ||
      null;

    const memBlock =
      settings.memoryEnabled && memories.length > 0
        ? `User Persistent Memories:\n${memories.slice(0, 25).map(m => `- ${m.content}`).join("\n")}`
        : "";
    const crossBlock =
      settings.memoryEnabled && setupCrossChat.trim()
        ? `Recent Cross-Chat Context:\n${setupCrossChat.trim().slice(0, 1800)}`
        : "";
    const skillBlock = activeSkill
      ? `Active User Skill (/${activeSkill.slug} — ${activeSkill.name}):\n${activeSkill.instruction}`
      : "";

    const systemText = [
      `You are Lexed Live, an intelligent real-time multimodal voice and vision assistant.`,
      LEXED_CREATOR_IDENTITY_PROMPT,
      `Vocal Persona (${voiceProfile.name} · ${voiceProfile.tone} · ${activeTone}): Speak naturally in crisp spoken cadence matching: ${voiceProfile.promptHint}.`,
      `Pixel-Honesty & Visual Precision Rule: Never guess, fabricate, or read blurry small text, code, numbers, UI labels, or distant objects if pixels are unclear or low-resolution. Whenever you need finer visual detail, tell the user briefly or invoke request_high_res_snapshot so you receive a full-resolution frame.`,
      `External Action Rule: Never claim you executed an external email or mutation automatically during live audio without user confirmation.`,
      memBlock,
      crossBlock,
      skillBlock,
    ]
      .filter(Boolean)
      .join("\n\n");

    return { systemText, prebuiltVoice: voiceProfile.geminiPrebuiltName };
  }

  function forwardToGemini(session: Session, item: BufferedFrame) {
    const msg = item.payload;
    if (msg.type === "realtimeInput") {
      if (msg.video?.data) {
        hasActiveVideoFrames = true;
        session.sendRealtimeInput({
          video: {
            mimeType: msg.video.mimeType || "image/jpeg",
            data: msg.video.data,
          },
        });
      } else if (msg.audio?.data) {
        session.sendRealtimeInput({
          audio: {
            mimeType: msg.audio.mimeType || "audio/pcm;rate=16000",
            data: msg.audio.data,
          },
        });
      } else if (typeof msg.text === "string" && msg.text) {
        session.sendRealtimeInput({ text: msg.text });
      } else if (msg.activityStart) {
        session.sendRealtimeInput({ activityStart: {} });
      } else if (msg.activityEnd) {
        session.sendRealtimeInput({ activityEnd: {} });
      } else if (msg.audioStreamEnd) {
        session.sendRealtimeInput({ audioStreamEnd: true });
      }
    } else if (msg.type === "clientContent") {
      session.sendClientContent({
        turns: [{ role: "user", parts: [{ text: msg.text }] }],
        turnComplete: msg.turnComplete !== false,
      });
    }
  }

  async function openGeminiLiveSession(resumeFromHandle?: string): Promise<void> {
    if (closed) return;
    const { systemText, prebuiltVoice } = await buildSystemInstructionText();
    const apiKey = geminiPool[activeKeyIndex % geminiPool.length];
    const client = createLiveAiClient(apiKey);
    let thisSessionReady = false;
    let promoted = false;
    let sessionRef: Session | null = null;

    const promoteSession = () => {
      if (promoted || closed || !sessionRef) return;
      promoted = true;
      const oldSession = activeSession;
      activeSession = sessionRef;
      setupCompleted = true;
      reconnecting = false;

      // Replay unacknowledged frames from local ring buffer so context stays seamless
      for (const buffered of ringBuffer) {
        try {
          forwardToGemini(sessionRef, buffered);
        } catch {
          break;
        }
      }

      if (oldSession && oldSession !== sessionRef) {
        try {
          oldSession.close();
        } catch {
          // ignore close errors on retired session
        }
      }

      sendJson(ws, {
        type: "ready",
        voice: prebuiltVoice,
        resumed: Boolean(resumeFromHandle),
      });
    };

    try {
      sessionRef = await client.live.connect({
        model: "gemini-4-live",
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: prebuiltVoice,
              },
            },
          },
          systemInstruction: { parts: [{ text: systemText }] },
          sessionResumption: {
            transparent: true,
            ...(resumeFromHandle ? { handle: resumeFromHandle } : {}),
          },
          contextWindowCompression: {
            triggerTokens: "80000",
            slidingWindow: { targetTokens: "40000" },
          },
          proactivity: {
            proactiveAudio: true,
            proactiveVideo: true,
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          tools: [
            {
              functionDeclarations: [
                {
                  name: "request_high_res_snapshot",
                  description:
                    "Captures a full-resolution camera or screen frame from the client whenever small text, code, numbers, or details in the 1 FPS stream are too blurry to read reliably.",
                  behavior: Behavior.NON_BLOCKING,
                  parametersJsonSchema: {
                    type: "object",
                    properties: {
                      reason: { type: "string" },
                    },
                  },
                },
                {
                  name: "search_web_grounding",
                  description:
                    "Searches the live web for factual verification during conversation without interrupting audio.",
                  behavior: Behavior.NON_BLOCKING,
                  parametersJsonSchema: {
                    type: "object",
                    properties: {
                      query: { type: "string" },
                    },
                    required: ["query"],
                  },
                },
              ],
            },
          ],
        },
        callbacks: {
          onopen: () => {
            // Wait strictly for setupComplete before sending frames
          },
          onmessage: (msg: LiveServerMessage) => {
            if (closed) return;

            if (msg.setupComplete) {
              thisSessionReady = true;
              promoteSession();
              return;
            }

            if (msg.sessionResumptionUpdate) {
              const nextHandle = msg.sessionResumptionUpdate.newHandle;
              if (nextHandle) {
                resumptionHandle = nextHandle;
              }
              const ackIdx = Number(
                msg.sessionResumptionUpdate.lastConsumedClientMessageIndex ?? -1
              );
              if (Number.isFinite(ackIdx) && ackIdx >= 0) {
                while (ringBuffer.length > 0 && ringBuffer[0].seq <= ackIdx) {
                  ringBuffer.shift();
                }
              }
            }

            if (msg.goAway) {
              sendJson(ws, {
                type: "status",
                text: "Refreshing seamless live connection…",
                timeLeft: msg.goAway.timeLeft,
              });
              if (!reconnecting && !closed) {
                reconnecting = true;
                void openGeminiLiveSession(resumptionHandle);
              }
            }

            const sc = msg.serverContent;
            if (sc) {
              if (sc.interrupted) {
                sendJson(ws, { type: "interrupted" });
              }
              if (sc.inputTranscription?.text) {
                sendJson(ws, {
                  type: "input_transcript",
                  text: sc.inputTranscription.text,
                  finished: Boolean(sc.inputTranscription.finished),
                });
              }
              if (sc.outputTranscription?.text) {
                sendJson(ws, {
                  type: "output_transcript",
                  text: sc.outputTranscription.text,
                  finished: Boolean(sc.outputTranscription.finished),
                });
              }
              const parts = sc.modelTurn?.parts ?? [];
              for (const part of parts) {
                if (part.inlineData?.data && part.inlineData.mimeType?.startsWith("audio/")) {
                  sendJson(ws, {
                    type: "audio",
                    mimeType: part.inlineData.mimeType,
                    data: part.inlineData.data,
                  });
                } else if (typeof part.text === "string" && part.text.trim()) {
                  sendJson(ws, { type: "text", text: part.text });
                }
              }
              if (sc.turnComplete) {
                sendJson(ws, { type: "turn_complete" });
              }
            }

            if (msg.toolCall?.functionCalls?.length && sessionRef) {
              void handleLiveToolCalls(sessionRef, msg.toolCall.functionCalls);
            }
          },
          onerror: (err: any) => {
            const detail = err?.message || "Gemini Live socket error";
            if (/api[_ ]?key[_ ]?not[_ ]?valid/i.test(detail)) {
              markGeminiApiKeyInvalid(apiKey);
            }
            if (!thisSessionReady && activeKeyIndex + 1 < geminiPool.length && !closed) {
              activeKeyIndex += 1;
              void openGeminiLiveSession(resumptionHandle);
              return;
            }
            sendJson(ws, { type: "error", code: "LIVE_SOCKET_ERROR", message: detail });
          },
          onclose: () => {
            if (!closed && sessionRef === activeSession && !reconnecting && resumptionHandle) {
              reconnecting = true;
              void openGeminiLiveSession(resumptionHandle);
            }
          },
        },
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Could not connect to Gemini Live.";
      if (activeKeyIndex + 1 < geminiPool.length && !closed) {
        activeKeyIndex += 1;
        await openGeminiLiveSession(resumeFromHandle);
        return;
      }
      sendJson(ws, { type: "error", code: "LIVE_CONNECT_FAILED", message: detail });
    }
  }

  async function handleLiveToolCalls(
    session: Session,
    calls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>
  ) {
    const responses: Array<{ id?: string; name: string; response: Record<string, unknown> }> = [];
    for (const call of calls) {
      const name = call.name || "";
      const callId = call.id || `call_${Date.now()}`;
      if (name === "request_high_res_snapshot") {
        sendJson(ws, {
          type: "request_high_res_snapshot",
          callId,
          reason: typeof call.args?.reason === "string" ? call.args.reason : "Inspection requested",
        });
        const captured = await new Promise<{ data: string; mimeType: string } | null>(resolve => {
          const timer = setTimeout(() => {
            pendingHighResResolvers.delete(callId);
            resolve(null);
          }, 5000);
          pendingHighResResolvers.set(callId, { resolve, timer });
        });
        if (captured) {
          session.sendRealtimeInput({
            video: { mimeType: captured.mimeType || "image/jpeg", data: captured.data },
          });
          responses.push({
            id: call.id,
            name,
            response: { ok: true, note: "Full-resolution frame delivered in stream." },
          });
        } else {
          responses.push({
            id: call.id,
            name,
            response: { ok: false, error: "Client camera/screen feed is not currently active." },
          });
        }
      } else if (name === "search_web_grounding") {
        const query = typeof call.args?.query === "string" ? call.args.query.trim() : "";
        if (query) {
          const searchResult = await searchFreeWeb(query, 4).catch(() => null);
          responses.push({
            id: call.id,
            name,
            response: { items: searchResult ?? [] },
          });
        } else {
          responses.push({ id: call.id, name, response: { items: [] } });
        }
      }
    }

    if (responses.length > 0 && !closed) {
      try {
        session.sendToolResponse({ functionResponses: responses });
      } catch {
        // Ignore if session swapped cleanly mid-response
      }
    }
  }

  // Open initial Gemini Live connection right away
  void openGeminiLiveSession();

  ws.on("message", raw => {
    let msg: ClientLiveMsg;
    try {
      msg = JSON.parse(String(raw)) as ClientLiveMsg;
    } catch {
      return;
    }

    if (msg.type === "setup") {
      setupVoiceId = msg.voiceId || setupVoiceId;
      setupVoiceTone = msg.voiceTone || setupVoiceTone;
      setupSkillId = msg.skillId || setupSkillId;
      setupSkillSlug = msg.skillSlug || setupSkillSlug;
      setupCrossChat = msg.crossChatMemory || setupCrossChat;
      return;
    }

    if (msg.type === "high_res_snapshot") {
      const pending = pendingHighResResolvers.get(msg.callId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingHighResResolvers.delete(msg.callId);
        pending.resolve(msg.data ? { data: msg.data, mimeType: msg.mimeType || "image/jpeg" } : null);
      }
      return;
    }

    if (msg.type === "realtimeInput" || msg.type === "clientContent") {
      pushRingBuffer(msg.type, msg);
      if (setupCompleted && activeSession) {
        try {
          forwardToGemini(activeSession, ringBuffer[ringBuffer.length - 1]);
        } catch {
          // Will replay when background resumption completes
        }
      }
    }
  });

  ws.on("close", () => {
    closed = true;
    clearInterval(billingTimer);
    for (const pending of pendingHighResResolvers.values()) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    pendingHighResResolvers.clear();
    if (activeSession) {
      try {
        activeSession.close();
      } catch {
        // ignore
      }
      activeSession = null;
    }
    // Sync final usage back safely if client disconnected unexpectedly
    void getUsageAndWalletSnapshot(user.id, ownerFlag).catch(() => undefined);
  });
}
