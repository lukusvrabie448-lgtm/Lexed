import { consumeTokens } from "./db";
import { sdk } from "./_core/sdk";
import { generateLexedText } from "./providers";
import type { Request, Response } from "express";

type Thinking = "Low" | "Medium" | "High" | "Max" | "Extreme";
type ResearchEvent =
  | { type: "stage"; stage: number; label: string; status: "active" | "complete" }
  | { type: "query"; query: string }
  | { type: "source"; status: "found" | "scraping" | "complete"; source: Source }
  | { type: "verification"; status: "active" | "complete"; detail: string }
  | { type: "result"; report: string; sources: Source[] }
  | { type: "error"; message: string };

type Source = {
  citation: number;
  url: string;
  domain: string;
  title: string;
  snippet: string;
  favicon: string;
  content?: string;
};

type SearchHit = { url: string; title: string; snippet: string };
const TOKEN_COST: Record<Thinking, number> = { Low: 1, Medium: 2, High: 3, Max: 5, Extreme: 10 };
const VALID_THINKING = new Set<Thinking>(["Low", "Medium", "High", "Max", "Extreme"]);

export const maxDuration = 300;

const hostname = (url: string) => {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "unknown source"; }
};
const favicon = (url: string) => `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname(url))}&sz=64`;
const unique = <T,>(items: T[], key: (item: T) => string) => [...new Map(items.map(item => [key(item), item])).values()];

export async function searchWeb(query: string, limit: number): Promise<SearchHit[]> {
  const tavily = process.env.TAVILY_API_KEY?.trim();
  const serper = process.env.SERPER_API_KEY?.trim() || process.env.SERPER_DEV_API_KEY?.trim();
  const brave = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (tavily) {
    const response = await fetch("https://api.tavily.com/search", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tavily}` }, body: JSON.stringify({ query, search_depth: "advanced", max_results: limit, include_answer: false }) });
    if (!response.ok) throw new Error(`Tavily returned ${response.status}`);
    const data = await response.json() as { results?: Array<{ url?: string; title?: string; content?: string }> };
    return (data.results ?? []).filter(item => item.url).map(item => ({ url: item.url!, title: item.title || hostname(item.url!), snippet: item.content || "" }));
  }
  if (serper) {
    const response = await fetch("https://google.serper.dev/search", { method: "POST", headers: { "content-type": "application/json", "X-API-KEY": serper }, body: JSON.stringify({ q: query, num: limit }) });
    if (!response.ok) throw new Error(`Serper returned ${response.status}`);
    const data = await response.json() as { organic?: Array<{ link?: string; title?: string; snippet?: string }> };
    return (data.organic ?? []).filter(item => item.link).map(item => ({ url: item.link!, title: item.title || hostname(item.link!), snippet: item.snippet || "" }));
  }
  if (brave) {
    const response = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`, { headers: { Accept: "application/json", "X-Subscription-Token": brave } });
    if (!response.ok) throw new Error(`Brave returned ${response.status}`);
    const data = await response.json() as { web?: { results?: Array<{ url?: string; title?: string; description?: string }> } };
    return (data.web?.results ?? []).filter(item => item.url).map(item => ({ url: item.url!, title: item.title || hostname(item.url!), snippet: item.description || "" }));
  }
  throw new Error("Deep Research needs an enabled Tavily, Serper.dev, or Brave Search API in the Web Search & Extraction vault.");
}

export function targetedSearchFromCritique(raw: string): string | null {
  const match = raw.match(/\{[\s\S]*\}/)?.[0];
  if (!match) return null;
  try {
    const parsed = JSON.parse(match) as { search_required?: unknown; targeted_query?: unknown };
    if (parsed.search_required !== true || typeof parsed.targeted_query !== "string") return null;
    const query = parsed.targeted_query.trim().slice(0, 500);
    return query.length >= 5 ? query : null;
  } catch { return null; }
}

const htmlToMarkdown = (html: string) => html.replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim().slice(0, 16000);

async function scrape(hit: SearchHit): Promise<Source> {
  let content = "";
  const jinaKey = process.env.JINA_API_KEY?.trim();
  const firecrawl = process.env.FIRECRAWL_API_KEY?.trim();
  if (firecrawl) {
    const response = await fetch("https://api.firecrawl.dev/v1/scrape", { method: "POST", headers: { "content-type": "application/json", Authorization: `Bearer ${firecrawl}` }, body: JSON.stringify({ url: hit.url, formats: ["markdown"] }) });
    if (response.ok) content = String(((await response.json()) as { data?: { markdown?: string } }).data?.markdown || "");
  }
  if (!content) {
    const readerUrl = `https://r.jina.ai/http://${hit.url.replace(/^https?:\/\//, "")}`;
    const response = await fetch(readerUrl, { headers: jinaKey ? { Authorization: `Bearer ${jinaKey}` } : undefined });
    if (response.ok) content = (await response.text()).slice(0, 16000);
  }
  if (!content) {
    const response = await fetch(hit.url, { headers: { "user-agent": "Lexed/1.0 research reader" }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`Page returned ${response.status}`);
    content = htmlToMarkdown(await response.text());
  }
  if (!content) throw new Error("No readable page content");
  return { citation: 0, url: hit.url, domain: hostname(hit.url), title: hit.title, snippet: hit.snippet || content.slice(0, 240), favicon: favicon(hit.url), content };
}

async function makePlan(prompt: string, thinking: Thinking, ownerUserId: number, alias?: string) {
  const result = await generateLexedText({ ownerUserId, alias, maxTokens: 900, thinking, messages: [{ role: "system", content: "You decompose a research request. Return JSON only: {\"queries\":[string],\"claims\":[string]}. Use 3 to 6 distinct queries. Do not browse or invent sources." }, { role: "user", content: `Depth: ${thinking}\nRequest: ${prompt}` }] });
  const raw = result.match(/\{[\s\S]*\}/)?.[0];
  if (!raw) return { queries: [prompt], claims: [prompt] };
  try {
    const parsed = JSON.parse(raw) as { queries?: unknown; claims?: unknown };
    const queries = Array.isArray(parsed.queries) ? parsed.queries.filter(item => typeof item === "string").slice(0, 6) as string[] : [prompt];
    return { queries: queries.length ? queries : [prompt], claims: Array.isArray(parsed.claims) ? parsed.claims.filter(item => typeof item === "string") as string[] : [prompt] };
  } catch { return { queries: [prompt], claims: [prompt] }; }
}

async function report(prompt: string, sources: Source[], verification: string, ownerUserId: number, alias?: string) {
  const context = sources.map(source => `[${source.citation}] ${source.title}\nURL: ${source.url}\n${source.content?.slice(0, 7000)}`).join("\n\n");
  const result = await generateLexedText({ ownerUserId, alias, maxTokens: 2200, messages: [{ role: "system", content: "You are Lexed Deep Research. Write a structured Markdown report. Every factual claim must use strict inline numbered citations like [1]. Use only citation numbers supplied in the source packet. Never invent URLs, citations, or facts not supported by the packet. If evidence conflicts, state the conflict and cite both sources. Do not add a References section because the client renders linked source cards." }, { role: "user", content: `Question: ${prompt}\nVerification notes: ${verification}\nSource packet:\n${context}` }] });
  return result || "The research pass completed without a report.";
}

export async function streamResearch(req: Request, res: Response) {
  const user = await sdk.authenticateRequest(req).catch(() => null);
  if (!user) return res.status(401).json({ message: "Sign in to run Deep Research." });
  const body = req.body as { prompt?: string; thinking?: Thinking; model?: string };
  const prompt = body.prompt?.trim();
  const thinking = VALID_THINKING.has(body.thinking as Thinking) ? body.thinking as Thinking : "High";
  if (!prompt || prompt.length > 12000) return res.status(400).json({ message: "A research question is required." });
  const owner = Boolean(process.env.LEXED_OWNER_EMAIL?.trim() && user.email?.toLowerCase() === process.env.LEXED_OWNER_EMAIL.trim().toLowerCase());
  const alias = typeof body.model === "string" && body.model.length <= 64 ? body.model : undefined;
  const debit = await consumeTokens(user.id, TOKEN_COST[thinking], owner);
  if (!debit) return res.status(403).json({ message: `Not enough tokens for ${thinking} research.` });

  res.status(200).set({ "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
  res.flushHeaders?.();
  let disconnected = false;
  const canWrite = () => !disconnected && !res.writableEnded && !res.destroyed;
  const send = (event: ResearchEvent | { type: "status"; text: string }) => { if (canWrite()) res.write(`data: ${JSON.stringify(event)}\n\n`); };
  const heartbeat = setInterval(() => send({ type: "status", text: "Research refinement is still in progress..." }), 3000);
  heartbeat.unref?.();
  const handleClose = () => { if (!res.writableEnded) disconnected = true; clearInterval(heartbeat); };
  res.on("close", handleClose);
  try {
    send({ type: "stage", stage: 1, label: "Decompose the objective", status: "active" });
    const plan = await makePlan(prompt, thinking, user.id, alias);
    for (const query of plan.queries) send({ type: "query", query });
    send({ type: "stage", stage: 1, label: "Decompose the objective", status: "complete" });
    send({ type: "stage", stage: 2, label: "Search and extract evidence", status: "active" });
    const hits = unique((await Promise.all(plan.queries.map(query => searchWeb(query, thinking === "Extreme" ? 10 : thinking === "Max" ? 8 : 6))).then(groups => groups.flat())), hit => hit.url).slice(0, thinking === "Low" ? 4 : thinking === "Medium" ? 5 : thinking === "High" ? 6 : 8);
    const sources: Source[] = [];
    for (const hit of hits) {
      const source = { citation: 0, url: hit.url, domain: hostname(hit.url), title: hit.title, snippet: hit.snippet, favicon: favicon(hit.url) };
      send({ type: "source", status: "found", source });
    }
    for (const hit of hits) {
      try {
        send({ type: "source", status: "scraping", source: { citation: 0, url: hit.url, domain: hostname(hit.url), title: hit.title, snippet: hit.snippet, favicon: favicon(hit.url) } });
        const source = await scrape(hit);
        source.citation = sources.length + 1;
        sources.push(source);
        send({ type: "source", status: "complete", source: { ...source, content: undefined } });
      } catch (error) {
        send({ type: "source", status: "complete", source: { citation: 0, url: hit.url, domain: hostname(hit.url), title: hit.title, snippet: error instanceof Error ? `Extraction failed: ${error.message}` : "Extraction failed", favicon: favicon(hit.url) } });
      }
    }
    send({ type: "stage", stage: 2, label: "Search and extract evidence", status: "complete" });
    let verification = "Initial evidence pass completed.";
    if (sources.length === 0) throw new Error("No pages could be extracted. Check the configured search and extraction providers.");
    if (["High", "Max", "Extreme"].includes(thinking)) {
      send({ type: "stage", stage: 3, label: "Cross-verify and close gaps", status: "active" });
      send({ type: "verification", status: "active", detail: "Checking claims for gaps and contradictions" });
      let hopQuery: string | null = null;
      let criticNotes = "";
      const evidenceSummary = `${plan.claims.join("\n")}\n\n${sources.map(source => `[${source.citation}] ${source.title}\n${source.content?.slice(0, 2500)}`).join("\n")}`;
      if (thinking === "Max" || thinking === "Extreme") {
        criticNotes = await generateLexedText({ ownerUserId: user.id, alias, maxTokens: 1100, thinking, messages: [
          { role: "system", content: "Act as an adversarial research critic. Inspect the claims and supplied evidence for direct conflicts or unanswered subquestions/gaps that materially matter. If and only if more outside evidence is needed to resolve one, return JSON only: {\"search_required\":true,\"targeted_query\":\"one precise query\",\"notes\":\"brief reason\"}. Otherwise return JSON only: {\"search_required\":false,\"targeted_query\":\"\",\"notes\":\"brief verification notes\"}. Never request a broad re-search." },
          { role: "user", content: evidenceSummary },
        ] });
        hopQuery = targetedSearchFromCritique(criticNotes);
      } else {
        // Preserve the existing High-mode independent verification search.
        hopQuery = `${plan.claims.slice(0, 2).join(" ")} independent verification contradictions`;
      }
      if (hopQuery) {
        send({ type: "query", query: hopQuery });
        try {
          const hopHits = unique(await searchWeb(hopQuery, 4), hit => hit.url).filter(hit => !sources.some(source => source.url === hit.url)).slice(0, 3);
          for (const hit of hopHits) {
            send({ type: "source", status: "found", source: { citation: 0, url: hit.url, domain: hostname(hit.url), title: hit.title, snippet: hit.snippet, favicon: favicon(hit.url) } });
            try {
              send({ type: "source", status: "scraping", source: { citation: 0, url: hit.url, domain: hostname(hit.url), title: hit.title, snippet: hit.snippet, favicon: favicon(hit.url) } });
              const source = await scrape(hit);
              source.citation = sources.length + 1;
              sources.push(source);
              send({ type: "source", status: "complete", source: { ...source, content: undefined } });
            } catch {
              // A failed follow-up page is not presented as a source card.
            }
          }
        } catch {
          send({ type: "verification", status: "active", detail: "Independent second-hop search unavailable; comparing the extracted evidence directly" });
        }
      }
      const crossCheck = await generateLexedText({ ownerUserId: user.id, alias, maxTokens: 1100, thinking, messages: [
        { role: "system", content: "Compare the supplied evidence. Return concise verification notes only. Identify unsupported claims, contradictions, and the exact citation numbers involved. Do not invent sources." },
        { role: "user", content: `${criticNotes ? `Initial adversarial critic notes:\n${criticNotes}\n\n` : ""}${plan.claims.join("\n")}\n\n${sources.map(source => `[${source.citation}] ${source.content?.slice(0, 2500)}`).join("\n")}` },
      ] });
      verification = crossCheck || criticNotes || verification;
      send({ type: "verification", status: "complete", detail: verification.slice(0, 500) });
      send({ type: "stage", stage: 3, label: "Cross-verify and close gaps", status: "complete" });
    }
    send({ type: "stage", stage: 4, label: "Write the cited report", status: "active" });
    const finalReport = await report(prompt, sources, verification, user.id, alias);
    send({ type: "stage", stage: 4, label: "Write the cited report", status: "complete" });
    send({ type: "result", report: finalReport, sources: sources.map(({ content: _content, ...source }) => source) });
  } catch (error) {
    send({ type: "error", message: error instanceof Error ? error.message : "Deep Research could not complete." });
  } finally {
    clearInterval(heartbeat);
    res.off("close", handleClose);
    if (!res.writableEnded) res.end();
  }
}
