import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  addUserInstruction,
  clearAudioRecordings,
  consumeGuestUse,
  consumeTokens,
  createPublicLink,
  deleteAudioRecording,
  deleteMcpServer,
  deletePublicLink,
  deleteUserInstruction,
  deleteUserMemory,
  getMcpServerById,
  getTokenSnapshot,
  getUserSettings,
  listAudioRecordings,
  listMcpServersForOwner,
  listPublicLinksForUser,
  listUserMemories,
  refundGuestUse,
  saveMcpServer,
  saveUserMemory,
  setMcpServerEnabled,
  updateMcpHealth,
  updateUserInstruction,
  updateUserSettings,
} from "./db";
import { inspectCallerAccess } from "./access-guard";
import { isStripeConfigured } from "./stripe";
import {
  evaluateAccessPolicy,
  FREE_DAILY_TOKENS,
  getRemainingGuestUses,
  GUEST_MAX_USES,
  PRO_DAILY_TOKENS,
  PRO_MODELS,
  PRO_PRICE_LABEL,
  ULTRA_DAILY_TOKENS,
  ULTRA_PRICE_LABEL,
} from "../shared/accessTier";
import {
  actorProcedure,
  adminProcedure,
  publicProcedure,
  router,
} from "./_core/trpc";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { generateLexedText, providerStatus, syncGroqModels, testGoogleLiveCall, testGroqChatCompletion } from "./providers";
import { discoverMcpServer } from "./mcp";
import { encryptVaultValue } from "./vault-crypto";
import { createComposioConnectLink, listComposioAccounts, listComposioToolkits, testComposioApiKey } from "./composio";
import { assertSafeMcpEndpoint } from "./network-safety";
import { isOwnerEmail } from "./_core/owner";
import { getManagedKeySummary, getTavilyApiKey, setManagedProviderKey } from "./runtime-keys";
import { LEXED_MAX_ATTACHMENTS, attachmentInputSchema } from "../shared/attachments";
const TOKEN_COST: Record<string, number> = {
  Low: 1,
  Medium: 2,
  High: 3,
  Max: 5,
  Extreme: 10,
};

const models = [
  "Jaer 4.5",
  "Jaer 4.8",
  "Nore 5.1",
  "Nore 5.2",
  "Maer 3.6",
  "Maer 4.3",
  "Soka 5.5",
] as const;
const thinkingModes = ["Low", "Medium", "High", "Max", "Extreme"] as const;

const isOwner = (email?: string | null) => isOwnerEmail(email);

function validateAuthHeaders(raw: string) {
  if (!raw.trim()) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new TRPCError({ code: "BAD_REQUEST", message: "Auth headers must be valid JSON." }); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TRPCError({ code: "BAD_REQUEST", message: "Auth headers must be a JSON object of header names and values." });
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 30 || entries.some(([key, item]) => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(key) || typeof item !== "string" || /[\r\n]/.test(item))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Each auth header must have a valid name and a single-line string value." });
  }
  return JSON.stringify(value);
}

export const appRouter = router({
  system: router({
    health: publicProcedure.query(() => ({
      status: "ok",
      service: "lexed" as const,
    })),
  }),
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),
  lexed: router({
    memory: router({
      list: actorProcedure.query(({ ctx }) => listUserMemories(ctx.actor.id)),
      save: actorProcedure.input(z.object({ content: z.string().trim().min(2).max(500) })).mutation(({ ctx, input }) => saveUserMemory(ctx.actor.id, input.content)),
      delete: actorProcedure.input(z.object({ id: z.number().int().positive() })).mutation(({ ctx, input }) => deleteUserMemory(ctx.actor.id, input.id)),
    }),
    snapshot: actorProcedure.query(async ({ ctx }) => {
      const access = await inspectCallerAccess(ctx.req, ctx.res, {
        issueCookie: true,
      });
      const tokens = access.isSignedIn
        ? await getTokenSnapshot(access.actor.id, access.isOwner)
        : { balance: 0, isOwner: false, lastResetAt: null };
      const guestUsesRemaining = access.isSignedIn
        ? null
        : getRemainingGuestUses(access.guestUsesUsed, GUEST_MAX_USES);
      return {
        firstName: ctx.user?.name?.split(/\s+/)[0] || "there",
        email: ctx.user?.email ?? null,
        role: access.isOwner ? "admin" : access.actor.role,
        isOwner: access.isOwner,
        isGuest: !access.isSignedIn,
        planTier: access.planTier,
        hasPro: access.hasPro,
        hasUltra: access.hasUltra,
        balance: access.isOwner || !access.isSignedIn ? null : tokens.balance,
        dailyQuota: access.isOwner ? null : access.isSignedIn ? access.dailyQuota : null,
        guestUsesUsed: access.isSignedIn ? 0 : access.guestUsesUsed,
        guestUsesRemaining,
        guestMaxUses: GUEST_MAX_USES,
        proDailyTokens: PRO_DAILY_TOKENS,
        ultraDailyTokens: ULTRA_DAILY_TOKENS,
        proPriceLabel: PRO_PRICE_LABEL,
        ultraPriceLabel: ULTRA_PRICE_LABEL,
        stripeConfigured: isStripeConfigured(),
        proModels: [...PRO_MODELS],
        lastResetAt: tokens.lastResetAt,
        models,
        thinkingModes,
      };
    }),
    chat: actorProcedure
      .input(
        z.object({
          prompt: z.string().max(12000).default(""),
          model: z.enum(models),
          thinking: z.enum(thinkingModes),
          tools: z.array(z.string()).max(5).default([]),
          attachments: z.array(attachmentInputSchema).max(LEXED_MAX_ATTACHMENTS).default([]),
          history: z
            .array(
              z.object({
                role: z.enum(["user", "assistant"]),
                content: z.string().max(12000),
              })
            )
            .max(20)
            .default([]),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const access = await inspectCallerAccess(ctx.req, ctx.res);
        const owner = access.isOwner;
        const feature = input.tools.includes("canvas") ? "canvas" : "chat";
        const decision = evaluateAccessPolicy({
          isSignedIn: access.isSignedIn,
          isOwner: owner,
          planTier: access.planTier,
          guestUsesUsed: access.guestUsesUsed,
          guestMaxUses: GUEST_MAX_USES,
          model: input.model,
          feature,
        });
        if (!decision.allowed) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: decision.message,
          });
        }

        const cost = TOKEN_COST[input.thinking];
        let remainingBalance: number | null = null;
        if (!access.isSignedIn && access.guestKey) {
          const guestDebit = await consumeGuestUse(access.guestKey, GUEST_MAX_USES);
          if (!guestDebit.allowed) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: `You've used all ${GUEST_MAX_USES} free guest uses. Sign in to keep going with ${FREE_DAILY_TOKENS} daily tokens.`,
            });
          }
        } else {
          const debit = await consumeTokens(access.actor.id, cost, owner);
          if (!debit) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: `Not enough tokens for ${input.thinking} mode. You need ${cost} tokens.`,
            });
          }
          remainingBalance = owner ? null : debit.balance;
        }

        const phases =
          input.thinking === "Low"
            ? ["Thinking…"]
            : [
                "Thinking…",
                "Contemplating…",
                "Synthesizing…",
              ];

        try {
          const settings = await getUserSettings(ctx.actor.id);
          const memories = settings.memoryEnabled ? await listUserMemories(ctx.actor.id) : [];
          const customInstructions = settings.instructionsEnabled
            ? settings.instructions.filter(item => item.enabled && item.rule.trim())
            : [];
          const instructionsBlock = customInstructions.length
            ? `\n\nUser Custom Instructions (always follow unless unsafe):\n${customInstructions.map(item => `- [${item.title}] ${item.rule}`).join("\n")}`
            : "";
          const content = await generateLexedText({
            ownerUserId: ctx.actor.id,
            alias: input.model,
            maxTokens: 1400,
            thinking: input.thinking,
            messages: [
              {
                role: "system",
                content: `You are Lexed, a lucid and concise AI assistant. The user selected the custom engine alias ${input.model} and ${input.thinking} thinking mode. Never rename yourself. Respond with useful Markdown and do not mention hidden orchestration.${instructionsBlock}\n\nThe following are user-approved persistent memories. Use them only when relevant, and never claim to remember anything outside this list:\n${memories.length ? memories.map(memory => `- ${memory.content}`).join("\n") : "(no saved memories)"}`,
              },
              ...input.history,
              {
                role: "user",
                content: input.prompt.trim() || "Analyze and inspect the attached files.",
                ...(input.attachments.length ? { attachments: input.attachments } : {}),
              },
            ],
          });
          return {
            content:
              content ||
              "Lexed completed the pass but returned no text. Try the same prompt again.",
            phases,
            model: input.model,
            thinking: input.thinking,
            cost,
            balance: remainingBalance,
            isOwner: owner,
          };
        } catch (error) {
          if (!access.isSignedIn && access.guestKey) {
            await refundGuestUse(access.guestKey).catch(() => undefined);
          }
          console.warn(
            "[Lexed] Managed LLM unavailable:",
            error instanceof Error ? error.message : "unknown error"
          );
          return {
            content: `Lexed is configured for **${input.model}** with **${input.thinking}** thinking, but the managed intelligence route is unavailable in this environment. Your request was accepted safely; connect the project’s managed LLM service or an admin-configured provider to receive a generated answer.`,
            phases,
            model: input.model,
            thinking: input.thinking,
            cost,
            balance: remainingBalance,
            isOwner: owner,
          };
        }
      }),
    settings: router({
      get: actorProcedure.query(({ ctx }) => getUserSettings(ctx.actor.id)),
      update: actorProcedure
        .input(
          z.object({
            enableCustomization: z.boolean().optional(),
            baseStyle: z.enum(["Default", "Listener", "Robot", "Nerd", "Cynic"]).optional(),
            customInstructionsText: z.string().max(2000).optional(),
            nickname: z.string().max(80).optional(),
            aboutYou: z.string().max(1200).optional(),
            instructionsEnabled: z.boolean().optional(),
            memoryEnabled: z.boolean().optional(),
            voiceProvider: z.enum(["auto", "groq", "tavus", "google"]).optional(),
            voiceId: z.string().trim().min(1).max(80).optional(),
            voiceTone: z.string().trim().min(1).max(40).optional(),
            voiceStyle: z.string().trim().min(1).max(40).optional(),
            activityEnabled: z.boolean().optional(),
            autoDeleteMonths: z.union([z.literal(3), z.literal(18), z.literal(36), z.null()]).optional(),
          })
        )
        .mutation(({ ctx, input }) => updateUserSettings(ctx.actor.id, input)),
      addInstruction: actorProcedure
        .input(
          z.object({
            title: z.string().trim().min(1).max(80),
            rule: z.string().trim().min(2).max(1200),
            enabled: z.boolean().optional(),
          })
        )
        .mutation(({ ctx, input }) => addUserInstruction(ctx.actor.id, input)),
      updateInstruction: actorProcedure
        .input(
          z.object({
            id: z.string().min(1).max(40),
            title: z.string().trim().min(1).max(80).optional(),
            rule: z.string().trim().min(2).max(1200).optional(),
            enabled: z.boolean().optional(),
          })
        )
        .mutation(async ({ ctx, input }) => {
          const updated = await updateUserInstruction(ctx.actor.id, input.id, {
            title: input.title,
            rule: input.rule,
            enabled: input.enabled,
          });
          if (!updated) throw new TRPCError({ code: "NOT_FOUND", message: "Instruction not found." });
          return updated;
        }),
      deleteInstruction: actorProcedure
        .input(z.object({ id: z.string().min(1).max(40) }))
        .mutation(async ({ ctx, input }) => {
          const removed = await deleteUserInstruction(ctx.actor.id, input.id);
          if (!removed) throw new TRPCError({ code: "NOT_FOUND", message: "Instruction not found." });
          return { success: true };
        }),
    }),
    activity: router({
      listRecordings: actorProcedure.query(({ ctx }) => listAudioRecordings(ctx.actor.id)),
      deleteRecording: actorProcedure
        .input(z.object({ id: z.string().min(1).max(40) }))
        .mutation(async ({ ctx, input }) => {
          const ok = await deleteAudioRecording(ctx.actor.id, input.id);
          if (!ok) throw new TRPCError({ code: "NOT_FOUND", message: "Audio recording not found." });
          return { success: true };
        }),
      clearRecordings: actorProcedure.mutation(async ({ ctx }) => {
        await clearAudioRecordings(ctx.actor.id);
        return { success: true };
      }),
      listPublicLinks: actorProcedure.query(({ ctx }) => listPublicLinksForUser(ctx.actor.id)),
      createPublicLink: actorProcedure
        .input(
          z.object({
            threadId: z.string().min(1).max(80),
            kind: z.enum(["chat", "response"]),
            title: z.string().trim().min(1).max(120),
            featureLabel: z.string().trim().max(48).nullable().optional(),
            messages: z
              .array(
                z.object({
                  role: z.enum(["user", "assistant"]),
                  content: z.string().min(1).max(32000),
                  meta: z.string().max(120).optional(),
                })
              )
              .min(1)
              .max(60),
          })
        )
        .mutation(({ ctx, input }) =>
          createPublicLink({
            userId: ctx.actor.id,
            threadId: input.threadId,
            kind: input.kind,
            title: input.title,
            featureLabel: input.featureLabel,
            messages: input.messages,
          })
        ),
      deletePublicLink: actorProcedure
        .input(z.object({ id: z.string().min(4).max(64) }))
        .mutation(async ({ ctx, input }) => {
          const ok = await deletePublicLink(ctx.actor.id, input.id);
          if (!ok) throw new TRPCError({ code: "NOT_FOUND", message: "Public link not found." });
          return { success: true };
        }),
    }),
    adminKeys: router({
      status: adminProcedure.query(({ ctx }) => {
        if (!isOwner(ctx.user.email)) throw new TRPCError({ code: "FORBIDDEN" });
        return getManagedKeySummary();
      }),
      save: adminProcedure
        .input(
          z.object({
            name: z.enum([
              "GEMINI_API_KEY",
              "GEMINI_API_KEYS",
              "GROQ_API_KEY",
              "GROQ_API_KEYS",
              "TAVUS_API_KEY",
              "TAVILY_API_KEY",
            ]),
            value: z.string().max(16000),
          })
        )
        .mutation(({ ctx, input }) => {
          if (!isOwner(ctx.user.email)) throw new TRPCError({ code: "FORBIDDEN" });
          setManagedProviderKey(input.name, input.value);
          return getManagedKeySummary();
        }),
    }),
    adminOverview: adminProcedure.query(async ({ ctx }) => {
      const owner = isOwner(ctx.user.email);
      if (!owner) throw new TRPCError({ code: "FORBIDDEN" });
      const mcpServers = await listMcpServersForOwner(ctx.user.id);
      return {
        webSearchExtraction: [
          { name: "Tavily", status: getTavilyApiKey() ? "configured" : "not configured", role: "Search API" },
          { name: "GitHub (Read-only)", status: (process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim()) ? "configured" : "not configured", role: "Repo Grounding" },
          { name: "Serper.dev", status: (process.env.SERPER_API_KEY?.trim() || process.env.SERPER_DEV_API_KEY?.trim()) ? "configured" : "not configured", role: "Search API" },
          { name: "Brave Search API", status: process.env.BRAVE_SEARCH_API_KEY?.trim() ? "configured" : "not configured", role: "Search API" },
          { name: "Firecrawl", status: process.env.FIRECRAWL_API_KEY?.trim() ? "configured" : "fallback available", role: "Page extraction" },
          { name: "Jina Reader", status: "https://r.jina.ai/ fallback", role: "Page extraction" },
          { name: "HTML → Markdown", status: "built in", role: "Cheerio / Readability fallback" },
        ],
        providers: await providerStatus(),
        mcpServers: mcpServers.map(server => ({ id: server.id, name: server.name, transport: server.transport, status: server.lastHealth, tools: server.toolCount, enabled: server.enabled === 1 })),
        ownerEmail: ctx.user.email,
      };
    }),
    mcp: router({
      list: actorProcedure.query(async ({ ctx }) => {
        const [servers, settings] = await Promise.all([
          listMcpServersForOwner(ctx.actor.id),
          getUserSettings(ctx.actor.id),
        ]);
        return {
          activityDisabled: !settings.activityEnabled,
          servers: servers.map(server => ({
            id: server.id,
            name: server.name,
            endpoint: server.endpoint,
            transport: server.transport,
            enabled: server.enabled === 1,
            status: server.lastHealth,
            toolCount: server.toolCount,
          })),
        };
      }),
      add: actorProcedure.input(z.object({ name: z.string().trim().min(1).max(120), endpoint: z.string().url().max(512), transport: z.enum(["http", "sse"]), authHeaders: z.string().max(12000).default(""), enabled: z.boolean().default(true) })).mutation(async ({ ctx, input }) => {
        let endpoint: string;
        try { endpoint = await assertSafeMcpEndpoint(input.endpoint); }
        catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "MCP endpoint is not allowed." }); }
        const headers = validateAuthHeaders(input.authHeaders);
        let encrypted: string | null = null;
        try { encrypted = headers ? encryptVaultValue(headers) : null; }
        catch (error) { throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "MCP encryption is not configured." }); }
        const id = await saveMcpServer({ ownerUserId: ctx.actor.id, name: input.name, endpoint, transport: input.transport, authHeaders: encrypted, enabled: input.enabled ? 1 : 0 });
        return { id };
      }),
      toggle: actorProcedure.input(z.object({ id: z.number().int().positive(), enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
        if (!await getMcpServerById(input.id, ctx.actor.id)) throw new TRPCError({ code: "NOT_FOUND", message: "MCP server not found." });
        await setMcpServerEnabled(input.id, ctx.actor.id, input.enabled);
        return { success: true };
      }),
      remove: actorProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        if (!await getMcpServerById(input.id, ctx.actor.id)) throw new TRPCError({ code: "NOT_FOUND", message: "MCP server not found." });
        await deleteMcpServer(input.id, ctx.actor.id);
        return { success: true };
      }),
      refresh: actorProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        const server = await getMcpServerById(input.id, ctx.actor.id);
        if (!server) throw new TRPCError({ code: "NOT_FOUND", message: "MCP server not found." });
        try {
          const connected = await discoverMcpServer(server);
          await updateMcpHealth(server.id, ctx.actor.id, "connected", connected.tools.length);
          await connected.client.close().catch(() => undefined);
          return { server: server.name, transport: connected.transport, tools: connected.tools.map(tool => ({ name: tool.name, description: tool.description ?? "", inputSchema: tool.inputSchema })) };
        } catch (error) {
          await updateMcpHealth(server.id, ctx.actor.id, "error", 0);
          throw new TRPCError({ code: "BAD_GATEWAY", message: error instanceof Error ? error.message : "MCP connection failed." });
        }
      }),
    }),
    providers: router({
      syncGroqModels: adminProcedure.mutation(async () => {
        try { return await syncGroqModels(); }
        catch (error) { throw new TRPCError({ code: "BAD_GATEWAY", message: error instanceof Error ? error.message : "Groq model synchronization failed." }); }
      }),
      testGroq: adminProcedure.mutation(async () => {
        try { return await testGroqChatCompletion(); }
        catch (error) { throw new TRPCError({ code: "BAD_GATEWAY", message: error instanceof Error ? error.message : "Groq live chat test failed." }); }
      }),
      testGoogle: adminProcedure.mutation(async () => {
        try { return await testGoogleLiveCall(); }
        catch (error) { throw new TRPCError({ code: "BAD_GATEWAY", message: error instanceof Error ? error.message : "Google live-call test failed." }); }
      }),
    }),
    providerStatus: publicProcedure.query(() => providerStatus()),
    composio: router({
      toolkits: actorProcedure.input(z.object({ search: z.string().max(100).optional() }).optional()).query(async ({ input }) => {
        try { return await listComposioToolkits(input?.search); }
        catch (error) { throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "Composio toolkit list is unavailable." }); }
      }),
      accounts: actorProcedure.query(async ({ ctx }) => {
        try { return await listComposioAccounts(`lexed_user_${ctx.actor.id}`); }
        catch (error) { throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "Composio connections are unavailable." }); }
      }),
      connect: actorProcedure.input(z.object({ toolkitSlug: z.string().min(1).max(100) })).mutation(async ({ ctx, input }) => {
        try { return await createComposioConnectLink(`lexed_user_${ctx.actor.id}`, input.toolkitSlug); }
        catch (error) { throw new TRPCError({ code: "BAD_GATEWAY", message: error instanceof Error ? error.message : "Could not start the Composio connection." }); }
      }),
      testKey: adminProcedure.mutation(async () => {
        try { return await testComposioApiKey(); }
        catch (error) { throw new TRPCError({ code: "BAD_GATEWAY", message: error instanceof Error ? error.message : "Composio API key test failed." }); }
      }),
    }),
  }),
});

export type AppRouter = typeof appRouter;

