import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { consumeTokens, deleteUserMemory, getTokenSnapshot, listUserMemories, saveUserMemory, getMcpServerById, listMcpServersForOwner, saveMcpServer, setMcpServerEnabled, deleteMcpServer, updateMcpHealth, getEncryptedGitHubReadToken, saveEncryptedGitHubReadToken, clearGitHubReadToken } from "./db";
import {
  adminProcedure,
  protectedProcedure,
  publicProcedure,
  router,
} from "./_core/trpc";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { generateLexedText, providerStatus, syncGroqModels, testGoogleLiveCall, testGroqChatCompletion } from "./providers";
import { discoverMcpServer } from "./mcp";
import { encryptVaultValue } from "./vault-crypto";
import { createComposioConnectLink, listComposioAccounts, listComposioToolkits } from "./composio";
import { assertSafeMcpEndpoint } from "./network-safety";

const OWNER_EMAIL = (process.env.LEXED_OWNER_EMAIL ?? "").trim().toLowerCase();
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

const isOwner = (email?: string | null) =>
  Boolean(OWNER_EMAIL && email && email.toLowerCase() === OWNER_EMAIL);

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
      list: protectedProcedure.query(({ ctx }) => listUserMemories(ctx.user.id)),
      save: protectedProcedure.input(z.object({ content: z.string().trim().min(2).max(500) })).mutation(({ ctx, input }) => saveUserMemory(ctx.user.id, input.content)),
      delete: protectedProcedure.input(z.object({ id: z.number().int().positive() })).mutation(({ ctx, input }) => deleteUserMemory(ctx.user.id, input.id)),
    }),
    snapshot: protectedProcedure.query(async ({ ctx }) => {
      const owner = isOwner(ctx.user.email);
      const tokens = await getTokenSnapshot(ctx.user.id, owner);
      return {
        firstName: ctx.user.name?.split(/\s+/)[0] || "there",
        email: ctx.user.email,
        role: owner ? "admin" : ctx.user.role,
        isOwner: owner,
        balance: owner ? null : tokens.balance,
        lastResetAt: tokens.lastResetAt,
        models,
        thinkingModes,
      };
    }),
    chat: protectedProcedure
      .input(
        z.object({
          prompt: z.string().min(1).max(12000),
          model: z.enum(models),
          thinking: z.enum(thinkingModes),
          tools: z.array(z.string()).max(5).default([]),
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
        const owner = isOwner(ctx.user.email);
        const cost = TOKEN_COST[input.thinking];
        const debit = await consumeTokens(ctx.user.id, cost, owner);
        if (!debit) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `Not enough tokens for ${input.thinking} mode. You need ${cost} tokens.`,
          });
        }

        const phases =
          input.thinking === "Low"
            ? ["Routing to the selected engine…"]
            : [
                "Routing across reasoning nodes…",
                "Cross-verifying the draft…",
                "Synthesizing the final response…",
              ];

        try {
          const memories = await listUserMemories(ctx.user.id);
          const content = await generateLexedText({
            ownerUserId: ctx.user.id,
            alias: input.model,
            maxTokens: 1400,
            thinking: input.thinking,
            messages: [
              {
                role: "system",
                content: `You are Lexed, a lucid and concise AI assistant. The user selected the custom engine alias ${input.model} and ${input.thinking} thinking mode. Never rename yourself. Respond with useful Markdown and do not mention hidden orchestration. The following are user-approved persistent memories. Use them only when relevant, and never claim to remember anything outside this list:\n${memories.length ? memories.map(memory => `- ${memory.content}`).join("\n") : "(no saved memories)"}`,
              },
              ...input.history,
              { role: "user", content: input.prompt },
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
            balance: owner ? null : debit.balance,
            isOwner: owner,
          };
        } catch (error) {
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
            balance: owner ? null : debit.balance,
            isOwner: owner,
          };
        }
      }),
    adminOverview: adminProcedure.query(async ({ ctx }) => {
      const owner = isOwner(ctx.user.email);
      if (!owner) throw new TRPCError({ code: "FORBIDDEN" });
      const mcpServers = await listMcpServersForOwner(ctx.user.id);
      return {
        webSearchExtraction: [
          { name: "Tavily", status: process.env.TAVILY_API_KEY?.trim() ? "configured" : "not configured", role: "Search API" },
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
    githubVault: router({
      status: adminProcedure.query(async ({ ctx }) => {
        if (!isOwner(ctx.user.email)) throw new TRPCError({ code: "FORBIDDEN" });
        return { configured: Boolean(await getEncryptedGitHubReadToken(ctx.user.id)) };
      }),
      save: adminProcedure.input(z.object({ token: z.string().trim().min(1).max(512).refine(value => !/[\r\n]/.test(value), "Token must be a single line.") })).mutation(async ({ ctx, input }) => {
        if (!isOwner(ctx.user.email)) throw new TRPCError({ code: "FORBIDDEN" });
        try { await saveEncryptedGitHubReadToken(ctx.user.id, encryptVaultValue(input.token)); }
        catch (error) { throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "Could not save the GitHub read-only token." }); }
        return { configured: true };
      }),
      clear: adminProcedure.mutation(async ({ ctx }) => {
        if (!isOwner(ctx.user.email)) throw new TRPCError({ code: "FORBIDDEN" });
        await clearGitHubReadToken(ctx.user.id);
        return { configured: false };
      }),
    }),
    mcp: router({
      list: adminProcedure.query(async ({ ctx }) => (await listMcpServersForOwner(ctx.user.id)).map(server => ({ id: server.id, name: server.name, endpoint: server.endpoint, transport: server.transport, enabled: server.enabled === 1, status: server.lastHealth, toolCount: server.toolCount }))),
      add: adminProcedure.input(z.object({ name: z.string().trim().min(1).max(120), endpoint: z.string().url().max(512), transport: z.enum(["http", "sse"]), authHeaders: z.string().max(12000).default(""), enabled: z.boolean().default(false) })).mutation(async ({ ctx, input }) => {
        let endpoint: string;
        try { endpoint = await assertSafeMcpEndpoint(input.endpoint); }
        catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "MCP endpoint is not allowed." }); }
        const headers = validateAuthHeaders(input.authHeaders);
        let encrypted: string | null = null;
        try { encrypted = headers ? encryptVaultValue(headers) : null; }
        catch (error) { throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "MCP encryption is not configured." }); }
        const id = await saveMcpServer({ ownerUserId: ctx.user.id, name: input.name, endpoint, transport: input.transport, authHeaders: encrypted, enabled: input.enabled ? 1 : 0 });
        return { id };
      }),
      toggle: adminProcedure.input(z.object({ id: z.number().int().positive(), enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
        if (!await getMcpServerById(input.id, ctx.user.id)) throw new TRPCError({ code: "NOT_FOUND", message: "MCP server not found." });
        await setMcpServerEnabled(input.id, ctx.user.id, input.enabled);
        return { success: true };
      }),
      remove: adminProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        if (!await getMcpServerById(input.id, ctx.user.id)) throw new TRPCError({ code: "NOT_FOUND", message: "MCP server not found." });
        await deleteMcpServer(input.id, ctx.user.id);
        return { success: true };
      }),
      refresh: adminProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        const server = await getMcpServerById(input.id, ctx.user.id);
        if (!server) throw new TRPCError({ code: "NOT_FOUND", message: "MCP server not found." });
        try {
          const connected = await discoverMcpServer(server);
          await updateMcpHealth(server.id, ctx.user.id, "connected", connected.tools.length);
          await connected.client.close().catch(() => undefined);
          return { server: server.name, transport: connected.transport, tools: connected.tools.map(tool => ({ name: tool.name, description: tool.description ?? "", inputSchema: tool.inputSchema })) };
        } catch (error) {
          await updateMcpHealth(server.id, ctx.user.id, "error", 0);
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
    providerStatus: protectedProcedure.query(() => providerStatus()),
    composio: router({
      toolkits: protectedProcedure.input(z.object({ search: z.string().max(100).optional() }).optional()).query(async ({ input }) => {
        try { return await listComposioToolkits(input?.search); }
        catch (error) { throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "Composio toolkit list is unavailable." }); }
      }),
      accounts: protectedProcedure.query(async ({ ctx }) => {
        try { return await listComposioAccounts(`lexed_user_${ctx.user.id}`); }
        catch (error) { throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "Composio connections are unavailable." }); }
      }),
      connect: protectedProcedure.input(z.object({ toolkitSlug: z.string().min(1).max(100) })).mutation(async ({ ctx, input }) => {
        try { return await createComposioConnectLink(`lexed_user_${ctx.user.id}`, input.toolkitSlug); }
        catch (error) { throw new TRPCError({ code: "BAD_GATEWAY", message: error instanceof Error ? error.message : "Could not start the Composio connection." }); }
      }),
    }),
  }),
});

export type AppRouter = typeof appRouter;
