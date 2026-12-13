import { assertSafeAgentTargetUrl } from "./network-safety";

export interface FreeWebHit {
  url: string;
  title: string;
  snippet: string;
}

export interface FreeExtractedPage {
  url: string;
  title: string;
  raw_content: string;
}

const DEFAULT_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Lexed/1.0",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : " ";
    });
}

function cleanText(raw: string, maxLen = 400): string {
  return decodeHtmlEntities(raw)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function isValidPublicWebUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.endsWith(".local") ||
      host === "bing.com" ||
      host === "www.bing.com"
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function parseBingRssHits(xml: string, limit = 8): FreeWebHit[] {
  const hits: FreeWebHit[] = [];
  const seen = new Set<string>();
  const itemMatches = xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
  for (const match of itemMatches) {
    const block = match[1];
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(block);
    const linkMatch = /<link\b[^>]*>([\s\S]*?)<\/link>/i.exec(block);
    const descMatch = /<description\b[^>]*>([\s\S]*?)<\/description>/i.exec(block);
    const url = decodeHtmlEntities(linkMatch?.[1] ?? "").trim();
    if (!url || !isValidPublicWebUrl(url) || seen.has(url)) continue;
    seen.add(url);
    const title = cleanText(titleMatch?.[1] ?? "", 200) || url;
    const snippet = cleanText(descMatch?.[1] ?? "", 450);
    hits.push({ url, title, snippet });
    if (hits.length >= limit) break;
  }
  return hits;
}

export function parseWikipediaSearchHits(payload: unknown, limit = 5): FreeWebHit[] {
  const data = payload && typeof payload === "object" ? (payload as Record<string, any>) : {};
  const list = Array.isArray(data?.query?.search) ? data.query.search : [];
  const hits: FreeWebHit[] = [];
  for (const item of list) {
    const title = typeof item?.title === "string" ? item.title.trim() : "";
    if (!title) continue;
    const slug = encodeURIComponent(title.replace(/\s+/g, "_"));
    const url = `https://en.wikipedia.org/wiki/${slug}`;
    const snippet = cleanText(typeof item?.snippet === "string" ? item.snippet : "", 360);
    hits.push({ url, title: `${title} — Wikipedia`, snippet });
    if (hits.length >= limit) break;
  }
  return hits;
}

export function parseHackerNewsHits(payload: unknown, limit = 5): FreeWebHit[] {
  const data = payload && typeof payload === "object" ? (payload as Record<string, any>) : {};
  const list = Array.isArray(data?.hits) ? data.hits : [];
  const hits: FreeWebHit[] = [];
  for (const item of list) {
    const url = typeof item?.url === "string" ? item.url.trim() : "";
    const title = typeof item?.title === "string" ? item.title.trim() : "";
    if (!url || !title || !isValidPublicWebUrl(url)) continue;
    const snippet = cleanText(
      typeof item?.story_text === "string"
        ? item.story_text
        : `${title} (${typeof item?.points === "number" ? item.points : 0} points)`,
      320
    );
    hits.push({ url, title, snippet });
    if (hits.length >= limit) break;
  }
  return hits;
}

export function htmlToReadableMarkdown(html: string): { title: string; markdown: string } {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = cleanText(titleMatch?.[1] ?? "", 200);
  const cleaned = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|aside)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|h1|h2|h3|h4|li|tr|section|article)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const lines = decodeHtmlEntities(cleaned)
    .split(/\n+/)
    .map(line => line.replace(/[ \t]+/g, " ").trim())
    .filter(line => line.length >= 2);
  return {
    title,
    markdown: lines.join("\n").slice(0, 14000),
  };
}

export function extractSameOriginLinks(html: string, baseUrl: string, limit = 20): string[] {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }
  const found: string[] = [];
  const seen = new Set<string>();
  const hrefMatches = html.matchAll(/href\s*=\s*["']([^"']+)["']/gi);
  for (const match of hrefMatches) {
    const rawHref = match[1]?.trim();
    if (!rawHref || rawHref.startsWith("#") || /^(?:javascript:|mailto:|tel:|data:)/i.test(rawHref)) continue;
    try {
      const resolved = new URL(rawHref, base);
      resolved.hash = "";
      if (resolved.origin !== base.origin) continue;
      if (/\.(?:png|jpe?g|gif|webp|svg|ico|css|js|woff2?|pdf|zip|mp4|mp3)$/i.test(resolved.pathname)) {
        continue;
      }
      const normalized = resolved.toString();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        found.push(normalized);
        if (found.length >= limit) break;
      }
    } catch {
      // ignore invalid href
    }
  }
  return found;
}

async function fetchBingRss(query: string, limit: number, signal?: AbortSignal): Promise<FreeWebHit[]> {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss&count=${Math.min(12, limit + 4)}`;
  const res = await fetch(url, {
    headers: DEFAULT_HEADERS,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Bing RSS returned ${res.status}`);
  const xml = await res.text();
  return parseBingRssHits(xml, limit);
}

async function fetchWikipediaHits(query: string, limit: number, signal?: AbortSignal): Promise<FreeWebHit[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=${Math.min(8, limit)}`;
  const res = await fetch(url, {
    headers: { "user-agent": "Lexed/1.0 (https://lexed.app)" },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`Wikipedia returned ${res.status}`);
  return parseWikipediaSearchHits(await res.json(), limit);
}

async function fetchHackerNewsHits(query: string, limit: number, signal?: AbortSignal): Promise<FreeWebHit[]> {
  const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=${Math.min(8, limit)}`;
  const res = await fetch(url, {
    headers: { "user-agent": "Lexed/1.0" },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`HN returned ${res.status}`);
  return parseHackerNewsHits(await res.json(), limit);
}

export async function searchFreeWeb(
  query: string,
  limit = 6,
  signal?: AbortSignal
): Promise<FreeWebHit[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  const merged: FreeWebHit[] = [];
  const seenUrls = new Set<string>();
  const addHits = (hits: FreeWebHit[]) => {
    for (const hit of hits) {
      if (!seenUrls.has(hit.url)) {
        seenUrls.add(hit.url);
        merged.push(hit);
      }
    }
  };

  try {
    const bingHits = await fetchBingRss(cleanQuery, limit, signal);
    addHits(bingHits);
  } catch {
    // continue to fallbacks
  }

  if (merged.length < Math.min(3, limit)) {
    const [wikiRes, hnRes] = await Promise.allSettled([
      fetchWikipediaHits(cleanQuery, Math.min(4, limit), signal),
      fetchHackerNewsHits(cleanQuery, Math.min(4, limit), signal),
    ]);
    if (wikiRes.status === "fulfilled") addHits(wikiRes.value);
    if (hnRes.status === "fulfilled") addHits(hnRes.value);
  }

  return merged.slice(0, limit);
}

export async function extractSinglePageFree(
  rawUrl: string,
  signal?: AbortSignal
): Promise<FreeExtractedPage> {
  const safeUrl = await assertSafeAgentTargetUrl(rawUrl);
  const jinaKey = process.env.JINA_API_KEY?.trim();
  const readerUrl = `https://r.jina.ai/http://${safeUrl.replace(/^https?:\/\//i, "")}`;

  try {
    const jinaRes = await fetch(readerUrl, {
      headers: {
        ...(jinaKey ? { Authorization: `Bearer ${jinaKey}` } : {}),
        "user-agent": DEFAULT_HEADERS["user-agent"],
      },
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
        : AbortSignal.timeout(10_000),
    });
    if (jinaRes.ok) {
      const text = (await jinaRes.text()).trim();
      if (text.length >= 60 && !/^Target URL returned error/i.test(text)) {
        const titleLine = /^Title:\s*(.+)$/m.exec(text)?.[1]?.trim() || safeUrl;
        return {
          url: safeUrl,
          title: titleLine.slice(0, 200),
          raw_content: text.slice(0, 14000),
        };
      }
    }
  } catch {
    // Fall through to direct fetch
  }

  const directRes = await fetch(safeUrl, {
    headers: DEFAULT_HEADERS,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(11_000)])
      : AbortSignal.timeout(11_000),
  });
  if (!directRes.ok) {
    throw new Error(`Page returned HTTP ${directRes.status}`);
  }
  const body = await directRes.text();
  const ct = (directRes.headers.get("content-type") || "").toLowerCase();
  if (!ct.includes("html")) {
    return {
      url: safeUrl,
      title: safeUrl,
      raw_content: body.slice(0, 14000),
    };
  }
  const { title, markdown } = htmlToReadableMarkdown(body);
  if (!markdown) throw new Error("Page contained no readable text.");
  return {
    url: safeUrl,
    title: title || safeUrl,
    raw_content: markdown,
  };
}

export async function extractPagesFree(
  urls: string[],
  signal?: AbortSignal
): Promise<{
  results: FreeExtractedPage[];
  failed_results: Array<{ url: string; error: string }>;
}> {
  const results: FreeExtractedPage[] = [];
  const failed_results: Array<{ url: string; error: string }> = [];

  const settled = await Promise.allSettled(
    urls.slice(0, 5).map(url => extractSinglePageFree(url, signal))
  );
  settled.forEach((outcome, index) => {
    const rawUrl = urls[index] ?? "";
    if (outcome.status === "fulfilled") {
      results.push(outcome.value);
    } else {
      failed_results.push({
        url: rawUrl,
        error: outcome.reason instanceof Error ? outcome.reason.message : "Extraction failed",
      });
    }
  });
  return { results, failed_results };
}

export async function mapSiteFree(
  rawUrl: string,
  limit = 12,
  signal?: AbortSignal
): Promise<{ base_url: string; results: string[] }> {
  const safeUrl = await assertSafeAgentTargetUrl(rawUrl);
  const res = await fetch(safeUrl, {
    headers: DEFAULT_HEADERS,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      : AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Site returned HTTP ${res.status}`);
  const html = await res.text();
  const links = extractSameOriginLinks(html, safeUrl, Math.min(20, Math.max(1, limit)));
  return { base_url: safeUrl, results: links.length ? links : [safeUrl] };
}

export async function crawlSiteFree(
  rawUrl: string,
  limit = 5,
  signal?: AbortSignal
): Promise<{
  base_url: string;
  results: FreeExtractedPage[];
  failed_results: Array<{ url: string; error: string }>;
}> {
  const mapped = await mapSiteFree(rawUrl, Math.min(10, limit + 2), signal);
  const targets = [mapped.base_url, ...mapped.results.filter(u => u !== mapped.base_url)].slice(
    0,
    Math.min(4, Math.max(1, limit))
  );
  const extracted = await extractPagesFree(targets, signal);
  return {
    base_url: mapped.base_url,
    ...extracted,
  };
}
