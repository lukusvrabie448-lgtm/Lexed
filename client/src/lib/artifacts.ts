export type ExtractedChatArtifact = {
  kind: "html" | "svg";
  title: string;
  code: string;
  previewHtml: string;
  sourceContext: "canvas" | "vm" | "inline";
};

function stripFences(raw: string): string {
  return raw
    .replace(/^\s*```[a-zA-Z0-9_-]*\s*\n?/, "")
    .replace(/\n?```\s*$/, "")
    .trim();
}

function extractTitleFromHtml(html: string, fallback: string): string {
  const titleMatch = /<title[^>]*>([\s\S]{1,120}?)<\/title>/i.exec(html);
  if (titleMatch?.[1]?.trim()) {
    return titleMatch[1].replace(/\s+/g, " ").trim();
  }
  const h1Match = /<h1[^>]*>([\s\S]{1,120}?)<\/h1>/i.exec(html);
  if (h1Match?.[1]) {
    const clean = h1Match[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (clean) return clean.slice(0, 80);
  }
  return fallback;
}

function wrapSvgAsHtml(svg: string, title: string): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${title.replace(/</g, "&lt;")}</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 16px;
      width: 100%;
      min-height: 100%;
      background: #0d0e11;
      color: #f4f4f5;
      display: grid;
      place-items: center;
      font-family: system-ui, -apple-system, sans-serif;
    }
    svg {
      max-width: 100%;
      height: auto;
      display: block;
    }
  </style>
</head>
<body>${svg}</body>
</html>`;
}

export function extractChatArtifact(message: {
  content?: string;
  context?: string;
  vmHtml?: string | null;
}): ExtractedChatArtifact | null {
  const rawContent = message.content ?? "";

  if (message.context === "canvas") {
    const cleaned = stripFences(rawContent);
    if (!cleaned || cleaned.length < 20) return null;
    return {
      kind: "html",
      title: extractTitleFromHtml(cleaned, "Canvas Artifact"),
      code: cleaned,
      previewHtml: cleaned,
      sourceContext: "canvas",
    };
  }

  if (message.vmHtml && message.vmHtml.trim().length > 40) {
    const cleaned = stripFences(message.vmHtml);
    return {
      kind: "html",
      title: extractTitleFromHtml(cleaned, "Agent VM Artifact"),
      code: cleaned,
      previewHtml: cleaned,
      sourceContext: "vm",
    };
  }

  if (!rawContent.trim()) return null;

  // Match fenced HTML blocks first
  const htmlFences = [...rawContent.matchAll(/```(?:html|htm)\s*\n([\s\S]*?)```/gi)]
    .map(match => match[1].trim())
    .filter(code => code.length >= 60 && /<[a-z!/]/i.test(code));

  if (htmlFences.length > 0) {
    const bestHtml = htmlFences.sort((a, b) => b.length - a.length)[0];
    return {
      kind: "html",
      title: extractTitleFromHtml(bestHtml, "Interactive HTML Artifact"),
      code: bestHtml,
      previewHtml: bestHtml,
      sourceContext: "inline",
    };
  }

  // Match fenced SVG blocks
  const svgFences = [...rawContent.matchAll(/```(?:svg|xml)\s*\n([\s\S]*?)```/gi)]
    .map(match => match[1].trim())
    .filter(code => /<svg\b[\s\S]*<\/svg>/i.test(code));

  if (svgFences.length > 0) {
    const bestSvg = svgFences.sort((a, b) => b.length - a.length)[0];
    return {
      kind: "svg",
      title: "Vector SVG Artifact",
      code: bestSvg,
      previewHtml: wrapSvgAsHtml(bestSvg, "Vector SVG Artifact"),
      sourceContext: "inline",
    };
  }

  // Match standalone unfenced full HTML documents
  const bareHtmlMatch = /(?:<!doctype\s+html[\s\S]*?<\/html>|<html\b[^>]*>[\s\S]*?<\/html>)/i.exec(
    rawContent
  );
  if (bareHtmlMatch?.[0] && bareHtmlMatch[0].trim().length >= 120) {
    const html = bareHtmlMatch[0].trim();
    return {
      kind: "html",
      title: extractTitleFromHtml(html, "Interactive HTML Artifact"),
      code: html,
      previewHtml: html,
      sourceContext: "inline",
    };
  }

  return null;
}
