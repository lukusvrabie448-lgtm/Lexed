import { getEncryptedGitHubReadToken } from "./db";
import { decryptVaultValue } from "./vault-crypto";

type RepoReference = { owner: string; repo: string; ref?: string; path?: string };

function parseGitHubReferences(prompt: string): RepoReference[] {
  const references: RepoReference[] = [];
  const urlPattern = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(blob|tree)\/([^\s/?#]+)(?:\/([^\s?#]+))?)?/g;
  for (const match of prompt.matchAll(urlPattern)) {
    const ref: RepoReference = { owner: match[1], repo: match[2].replace(/\.git$/i, "") };
    if (match[4]) ref.ref = decodeURIComponent(match[4]);
    if (match[3] === "blob" && match[5]) ref.path = decodeURIComponent(match[5]);
    references.push(ref);
  }
  return references.filter((item, index) => references.findIndex(other => other.owner.toLowerCase() === item.owner.toLowerCase() && other.repo.toLowerCase() === item.repo.toLowerCase() && other.path === item.path) === index).slice(0, 3);
}

async function githubRequest(path: string, token: string) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "Lexed-Code-ReadOnly",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`GitHub context request failed (${response.status}).`);
  return response.json() as Promise<any>;
}

function safeSegment(value: string) {
  return encodeURIComponent(value).replace(/%2F/gi, "/");
}

async function fetchGitHubFile(owner: string, repo: string, path: string, ref: string | undefined, token: string) {
  const query = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const data = await githubRequest(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${safeSegment(path)}${query}`, token);
  if (Array.isArray(data) || typeof data?.content !== "string" || data.encoding !== "base64") return "";
  return Buffer.from(data.content.replace(/\s/g, ""), "base64").toString("utf8").slice(0, 12000);
}

export async function fetchReferencedGitHubContext(prompt: string, userId: number, isOwner: boolean) {
  const references = parseGitHubReferences(prompt);
  if (!references.length) return "";
  let token = "";
  if (isOwner) {
    try {
      const encrypted = await getEncryptedGitHubReadToken(userId);
      token = encrypted ? decryptVaultValue(encrypted) : "";
    } catch {
      throw new Error("The encrypted GitHub Vault token could not be read. Check the vault encryption configuration.");
    }
  }
  const sections: string[] = [];
  let totalChars = 0;
  for (const reference of references) {
    try {
      const repoPath = `/repos/${encodeURIComponent(reference.owner)}/${encodeURIComponent(reference.repo)}`;
      const repository = await githubRequest(repoPath, token);
      const branch = reference.ref || String(repository.default_branch || "main");
      let paths: string[] = [];
      if (reference.path) paths = [reference.path];
      else {
        const tree = await githubRequest(`${repoPath}/git/trees/${encodeURIComponent(branch)}?recursive=1`, token);
        const allPaths: string[] = (Array.isArray(tree.tree) ? tree.tree : []).filter((entry: any) => entry?.type === "blob" && typeof entry.path === "string").map((entry: any) => String(entry.path));
        const keywords = prompt.toLowerCase().split(/[^a-z0-9_-]+/).filter(word => word.length > 3);
        const score = (path: string) => (/(^|\/)(readme|package\.json|tsconfig\.json|vite\.config|src\/index|src\/main|app\.)/i.test(path) ? 5 : 0) + keywords.reduce((sum, word) => sum + (path.toLowerCase().includes(word) ? 1 : 0), 0);
        paths = allPaths.filter((path: string) => /\.(?:md|json|ts|tsx|js|jsx|css|html|py|go|rs)$/i.test(path)).sort((a: string, b: string) => score(b) - score(a)).slice(0, 10);
      }
      sections.push(`Repository ${reference.owner}/${reference.repo} (${branch})`);
      for (const path of paths) {
        if (totalChars > 36000) break;
        const content = await fetchGitHubFile(reference.owner, reference.repo, path, branch, token).catch(() => "");
        if (!content) continue;
        const bounded = content.slice(0, Math.min(10000, 36000 - totalChars));
        sections.push(`File: ${path}\n\`\`\`${/\.(?:ts|tsx|js|jsx|json|css|html|py|go|rs)$/i.test(path) ? path.split(".").pop() : "text"}\n${bounded}\n\`\`\``);
        totalChars += bounded.length;
      }
    } catch (error) {
      sections.push(`Repository ${reference.owner}/${reference.repo}: ${error instanceof Error ? error.message : "context unavailable"}`);
    }
  }
  return sections.join("\n\n").slice(0, 38000);
}

export async function fetchTavilyDocs(query: string) {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (!apiKey) return "";
  try {
    const searchResponse = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: apiKey, query, search_depth: "basic", max_results: 3, include_answer: true }),
      signal: AbortSignal.timeout(20000),
    });
    if (!searchResponse.ok) return "";
    const search = await searchResponse.json() as { answer?: string; results?: Array<{ url?: string; title?: string; content?: string }> };
    const results = (search.results ?? []).slice(0, 3);
    let extracted: Array<{ url?: string; raw_content?: string }> = [];
    const urls = results.map(result => result.url).filter((url): url is string => typeof url === "string" && /^https?:\/\//.test(url));
    if (urls.length) {
      const response = await fetch("https://api.tavily.com/extract", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ api_key: apiKey, urls }),
        signal: AbortSignal.timeout(25000),
      });
      if (response.ok) extracted = ((await response.json()) as { results?: typeof extracted }).results ?? [];
    }
    const details = results.map(result => {
      const extractedText = extracted.find(item => item.url === result.url)?.raw_content;
      return `Source: ${result.title || result.url}\nURL: ${result.url || ""}\n${(extractedText || result.content || "").slice(0, 5000)}`;
    });
    return [`Tavily answer: ${(search.answer || "").slice(0, 2000)}`, ...details].filter(Boolean).join("\n\n").slice(0, 14000);
  } catch {
    return "";
  }
}

export function containsGitHubReference(prompt: string) {
  return parseGitHubReferences(prompt).length > 0;
}
