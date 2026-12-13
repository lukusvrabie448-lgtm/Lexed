import type { LexedCodeFile } from "@shared/lexedCode";

function normalizeRelPath(raw: string): string {
  return raw.replace(/^\.?\//, "").replace(/\\/g, "/");
}

function resolveRelPath(fromFile: string, specifier: string): string {
  const cleanSpec = specifier.split(/[?#]/)[0];
  if (!cleanSpec.startsWith(".")) return normalizeRelPath(cleanSpec);
  const fromParts = normalizeRelPath(fromFile).split("/");
  fromParts.pop();
  for (const part of cleanSpec.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") fromParts.pop();
    else fromParts.push(part);
  }
  return fromParts.join("/");
}

function findMatchingFile(
  files: LexedCodeFile[],
  refPath: string,
  fromFile?: string
): LexedCodeFile | undefined {
  const target = fromFile ? resolveRelPath(fromFile, refPath) : normalizeRelPath(refPath.split(/[?#]/)[0]);
  const withJs = target.endsWith(".js") || target.endsWith(".mjs") || target.endsWith(".ts") ? target : `${target}.js`;
  return (
    files.find(file => normalizeRelPath(file.path) === target) ??
    files.find(file => normalizeRelPath(file.path) === withJs) ??
    files.find(file => normalizeRelPath(file.path).endsWith(`/${target}`))
  );
}

function isLocalModuleSpecifier(specifier: string): boolean {
  return specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("/");
}

function hasEsModuleSyntax(code: string): boolean {
  return /(^|[\n;])\s*(?:import|export)\b/.test(code);
}

function transpileLocalEsmToCommonJs(code: string, fromFile: string, allScripts: LexedCodeFile[]): string {
  const resolveTarget = (spec: string) => {
    const matched = findMatchingFile(allScripts, spec, fromFile);
    return matched ? normalizeRelPath(matched.path) : resolveRelPath(fromFile, spec);
  };

  let out = code;

  // Handle side-effect local imports: import './foo.js';
  out = out.replace(
    /(^|[\n;])[ \t]*import[ \t]+["']([^"']+)["'][ \t]*;?/g,
    (match, lead: string, spec: string) =>
      isLocalModuleSpecifier(spec) ? `${lead}__require(${JSON.stringify(resolveTarget(spec))});` : match
  );

  // Handle default + named local imports: import Def, { a, b as c } from './foo.js';
  out = out.replace(
    /(^|[\n;])[ \t]*import[ \t]+([A-Za-z_$][\w$]*)[ \t]*,[ \t]*\{([\s\S]*?)\}[ \t]+from[ \t]+["']([^"']+)["'][ \t]*;?/g,
    (match, lead: string, defName: string, named: string, spec: string) => {
      if (!isLocalModuleSpecifier(spec)) return match;
      const mapped = named.replace(/\b([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)\b/g, "$1: $2");
      const req = `__require(${JSON.stringify(resolveTarget(spec))})`;
      return `${lead}const { default: ${defName}, ${mapped} } = ${req};`;
    }
  );

  // Handle namespace local imports: import * as Ns from './foo.js';
  out = out.replace(
    /(^|[\n;])[ \t]*import[ \t]+\*[ \t]+as[ \t]+([A-Za-z_$][\w$]*)[ \t]+from[ \t]+["']([^"']+)["'][ \t]*;?/g,
    (match, lead: string, nsName: string, spec: string) =>
      isLocalModuleSpecifier(spec)
        ? `${lead}const ${nsName} = __require(${JSON.stringify(resolveTarget(spec))});`
        : match
  );

  // Handle named local imports (including multi-line): import { a, b as c } from './foo.js';
  out = out.replace(
    /(^|[\n;])[ \t]*import[ \t]+\{([\s\S]*?)\}[ \t]+from[ \t]+["']([^"']+)["'][ \t]*;?/g,
    (match, lead: string, named: string, spec: string) => {
      if (!isLocalModuleSpecifier(spec)) return match;
      const mapped = named.replace(/\b([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)\b/g, "$1: $2");
      return `${lead}const { ${mapped} } = __require(${JSON.stringify(resolveTarget(spec))});`;
    }
  );

  // Handle default local imports: import Foo from './foo.js';
  out = out.replace(
    /(^|[\n;])[ \t]*import[ \t]+([A-Za-z_$][\w$]*)[ \t]+from[ \t]+["']([^"']+)["'][ \t]*;?/g,
    (match, lead: string, defName: string, spec: string) => {
      if (!isLocalModuleSpecifier(spec)) return match;
      const modVar = `__mod_${defName}_${Math.abs(defName.charCodeAt(0))}`;
      const req = `__require(${JSON.stringify(resolveTarget(spec))})`;
      return `${lead}const ${modVar} = ${req}; const ${defName} = ${modVar} && ("default" in ${modVar}) ? ${modVar}.default : ${modVar};`;
    }
  );

  // Handle re-exports: export { a, b as c } from './foo.js';
  out = out.replace(
    /(^|[\n;])[ \t]*export[ \t]+\{([\s\S]*?)\}[ \t]+from[ \t]+["']([^"']+)["'][ \t]*;?/g,
    (match, lead: string, named: string, spec: string) => {
      if (!isLocalModuleSpecifier(spec)) return match;
      const entries = named
        .split(",")
        .map(s => s.trim())
        .filter(Boolean)
        .map(part => {
          const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
          return asMatch ? [asMatch[1], asMatch[2]] : [part, part];
        });
      const req = `__require(${JSON.stringify(resolveTarget(spec))})`;
      return `${lead}Object.assign(__exports, (() => { const _m = ${req}; return { ${entries.map(([src, dst]) => `${dst}: _m.${src}`).join(", ")} }; })());`;
    }
  );

  // Handle export * from './foo.js';
  out = out.replace(
    /(^|[\n;])[ \t]*export[ \t]+\*[ \t]+from[ \t]+["']([^"']+)["'][ \t]*;?/g,
    (match, lead: string, spec: string) =>
      isLocalModuleSpecifier(spec)
        ? `${lead}Object.assign(__exports, __require(${JSON.stringify(resolveTarget(spec))}));`
        : match
  );

  // Handle export default class/function Name or expression
  const exportedDecls: string[] = [];
  let defaultNamedExport: string | null = null;
  out = out.replace(
    /(^|[\n;])[ \t]*export[ \t]+default[ \t]+((?:async[ \t]+)?(?:function\*?|class)[ \t]+([A-Za-z_$][\w$]*))/g,
    (_m, lead: string, decl: string, symName: string) => {
      defaultNamedExport = symName;
      return `${lead}${decl}`;
    }
  );
  out = out.replace(
    /(^|[\n;])[ \t]*export[ \t]+default[ \t]+/g,
    "$1__exports.default = "
  );

  // Handle export class / function / async function
  out = out.replace(
    /(^|[\n;])[ \t]*export[ \t]+((?:async[ \t]+)?function\*?[ \t]+([A-Za-z_$][\w$]*)|class[ \t]+([A-Za-z_$][\w$]*))/g,
    (_m, lead: string, decl: string, fnName?: string, clsName?: string) => {
      const name = fnName || clsName;
      if (name) exportedDecls.push(name);
      return `${lead}${decl}`;
    }
  );

  // Handle export const / let / var a = ..., b = ...
  out = out.replace(
    /(^|[\n;])[ \t]*export[ \t]+(const|let|var)[ \t]+([A-Za-z_$][\w$]*)/g,
    (_m, lead: string, kind: string, varName: string) => {
      exportedDecls.push(varName);
      return `${lead}${kind} ${varName}`;
    }
  );

  // Handle export { a, b as c }; (including multi-line)
  const deferredExportBlocks: string[] = [];
  out = out.replace(
    /(^|[\n;])[ \t]*export[ \t]*\{([\s\S]*?)\}[ \t]*;?/g,
    (_m, lead: string, body: string) => {
      const assigns = body
        .split(",")
        .map(s => s.trim())
        .filter(Boolean)
        .map(part => {
          const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
          return asMatch ? `__exports.${asMatch[2]} = ${asMatch[1]};` : `__exports.${part} = ${part};`;
        });
      deferredExportBlocks.push(...assigns);
      return lead;
    }
  );

  const trailer = [
    ...(defaultNamedExport ? [`__exports.default = ${defaultNamedExport};`] : []),
    ...exportedDecls.map(name => `__exports.${name} = typeof ${name} !== "undefined" ? ${name} : undefined;`),
    ...deferredExportBlocks,
  ].join("\n");

  return trailer ? `${out}\n${trailer}` : out;
}

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, "<\\/script");
}

export function bundleProjectToSingleHtml(files: LexedCodeFile[]): string {
  if (!files.length) {
    return "<!doctype html><html><body style='background:#050505;color:#fff;font-family:system-ui;padding:24px'>No generated files yet.</body></html>";
  }

  const indexFile =
    files.find(file => /(^|\/)index\.html?$/i.test(file.path)) ??
    files.find(file => /\.html?$/i.test(file.path));

  const cssFiles = files.filter(file => /\.css$/i.test(file.path));
  const scriptFiles = files.filter(file => /\.(?:m?js|ts)$/i.test(file.path));
  const usedCss = new Set<string>();
  const entryModules: string[] = [];
  const classicInlineScripts: string[] = [];

  const imageAssets = files.filter(
    file => file.language === "image" || /^data:image\/[a-z0-9.+-]+;base64,/i.test(file.content)
  );
  const assetDataMap: Record<string, string> = {};
  for (const asset of imageAssets) {
    const norm = normalizeRelPath(asset.path);
    assetDataMap[norm] = asset.content;
    assetDataMap[`./${norm}`] = asset.content;
    assetDataMap[`/${norm}`] = asset.content;
    const base = norm.split("/").pop();
    if (base && !assetDataMap[base]) assetDataMap[base] = asset.content;
  }

  const resolveLocalAssetUri = (rawRef: string): string | null => {
    const clean = rawRef.split(/[?#]/)[0].trim();
    if (!clean || /^(?:https?:|data:|blob:|mailto:|#)/i.test(clean)) return null;
    const norm = normalizeRelPath(clean);
    return (
      assetDataMap[clean] ??
      assetDataMap[norm] ??
      assetDataMap[`./${norm}`] ??
      assetDataMap[norm.split("/").pop() || ""] ??
      null
    );
  };

  let html =
    indexFile?.content ??
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Lexed Code App</title>
</head>
<body>
  <div id="app"></div>
</body>
</html>`;

  html = html.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi,
    (match, href: string) => {
      if (/^https?:\/\//i.test(href)) return match;
      const found = findMatchingFile(cssFiles, href);
      if (!found) return match;
      usedCss.add(found.path);
      return `<style data-source="${found.path}">\n${found.content}\n</style>`;
    }
  );

  const usesModuleBundler =
    /<script\b[^>]*type=["']module["'][^>]*src=/i.test(html) ||
    scriptFiles.some(file => hasEsModuleSyntax(file.content));

  const htmlScriptRefs: string[] = [];
  html = html.replace(
    /<script\b([^>]*)src=["']([^"']+)["']([^>]*)>[\s\S]*?<\/script>/gi,
    (match, before: string, src: string, after: string) => {
      if (/^https?:\/\//i.test(src)) return match;
      const found = findMatchingFile(scriptFiles, src);
      if (!found) return match;
      const normPath = normalizeRelPath(found.path);
      htmlScriptRefs.push(normPath);
      const isModuleTag = /\btype=["']module["']/i.test(`${before} ${after}`);
      if (usesModuleBundler || isModuleTag || hasEsModuleSyntax(found.content)) {
        entryModules.push(normPath);
        return `<!--lexed-module-entry:${normPath}-->`;
      }
      classicInlineScripts.push(normPath);
      const cleanedAttrs = `${before} ${after}`.replace(/\btype=["']module["']/gi, "");
      return `<script${cleanedAttrs} data-source="${found.path}">\n${escapeInlineScript(found.content)}\n</script>`;
    }
  );

  const remainingCss = cssFiles
    .filter(file => !usedCss.has(file.path))
    .map(file => `<style data-source="${file.path}">\n${file.content}\n</style>`)
    .join("\n");

  if (remainingCss) {
    html = /<\/head>/i.test(html)
      ? html.replace(/<\/head>/i, `${remainingCss}\n</head>`)
      : `${remainingCss}\n${html}`;
  }

  if (Object.keys(assetDataMap).length > 0) {
    html = html
      .replace(/(<img\b[^>]*\bsrc=["'])([^"']+)(["'])/gi, (m, pre: string, src: string, post: string) => {
        const resolved = resolveLocalAssetUri(src);
        return resolved ? `${pre}${resolved}${post}` : m;
      })
      .replace(/url\(\s*(["']?)([^)"']+)\1\s*\)/gi, (m, q: string, ref: string) => {
        const resolved = resolveLocalAssetUri(ref);
        return resolved ? `url(${q}${resolved}${q})` : m;
      });

    const assetResolverScript = `<script data-lexed-assets="true">
(() => {
  const __assets = ${JSON.stringify(assetDataMap)};
  window.__LEXED_ASSETS__ = __assets;
  const resolveSrc = (raw) => {
    if (typeof raw !== "string") return raw;
    const clean = raw.split(/[?#]/)[0].trim();
    if (!clean || /^(?:https?:|data:|blob:)/i.test(clean)) return raw;
    const norm = clean.replace(/^\\.?\\//, "").replace(/\\\\/g, "/");
    return __assets[clean] || __assets[norm] || __assets["./" + norm] || __assets[norm.split("/").pop() || ""] || raw;
  };
  const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  if (desc && desc.set) {
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      configurable: true,
      get: desc.get,
      set(val) { return desc.set.call(this, resolveSrc(val)); },
    });
  }
  const origSetAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, val) {
    if (this.tagName === "IMG" && String(name).toLowerCase() === "src") {
      return origSetAttr.call(this, name, resolveSrc(String(val)));
    }
    return origSetAttr.call(this, name, val);
  };
  const rewriteDom = () => {
    document.querySelectorAll("img[src]").forEach((img) => {
      const cur = img.getAttribute("src") || "";
      const next = resolveSrc(cur);
      if (next !== cur) origSetAttr.call(img, "src", next);
    });
  };
  if (typeof MutationObserver === "function") {
    new MutationObserver(rewriteDom).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  }
})();
</script>`;
    html = /<\/head>/i.test(html)
      ? html.replace(/<\/head>/i, `${assetResolverScript}\n</head>`)
      : `${assetResolverScript}\n${html}`;
  }

  if (usesModuleBundler) {
    const definitions = scriptFiles
      .map(file => {
        const key = normalizeRelPath(file.path);
        const body = escapeInlineScript(transpileLocalEsmToCommonJs(file.content, file.path, scriptFiles));
        return `__lexedDefine(${JSON.stringify(key)}, function(__exports, __require) {\n${body}\n});`;
      })
      .join("\n\n");

    const entriesToRun = entryModules.length
      ? entryModules
      : scriptFiles
          .filter(file => /(?:main|index|app)\./i.test(file.path))
          .map(file => normalizeRelPath(file.path));
    const fallbackEntries = entriesToRun.length
      ? entriesToRun
      : scriptFiles.map(file => normalizeRelPath(file.path));

    const runtimeScript = `<script data-lexed-bundle="esm">
(() => {
  const __mods = Object.create(null);
  const __cache = Object.create(null);
  function __lexedDefine(id, factory) {
    __mods[id] = factory;
  }
  function __lexedRequire(id) {
    const clean = String(id).replace(/^\\.?\\//, "");
    if (__cache[clean]) return __cache[clean].exports;
    const factory = __mods[clean];
    if (!factory) throw new Error("Missing bundled module: " + clean);
    const mod = { exports: {} };
    __cache[clean] = mod;
    factory(mod.exports, __lexedRequire);
    return mod.exports;
  }
  ${definitions}
  const __entries = ${JSON.stringify([...new Set(fallbackEntries)])};
  for (const __entry of __entries) __lexedRequire(__entry);
})();
</script>`;

    let injectedBundle = false;
    html = html.replace(/<!--lexed-module-entry:[^>]+-->/g, () => {
      if (injectedBundle) return "";
      injectedBundle = true;
      return runtimeScript;
    });
    if (!injectedBundle) {
      html = /<\/body>/i.test(html)
        ? html.replace(/<\/body>/i, `${runtimeScript}\n</body>`)
        : `${html}\n${runtimeScript}`;
    }
  } else {
    const unreferenced = scriptFiles
      .filter(file => !classicInlineScripts.includes(normalizeRelPath(file.path)))
      .sort((a, b) => {
        const aMain = /(?:main|index|app)\./i.test(a.path) ? 1 : 0;
        const bMain = /(?:main|index|app)\./i.test(b.path) ? 1 : 0;
        return aMain - bMain;
      })
      .map(
        file =>
          `<script data-source="${file.path}">\n${escapeInlineScript(file.content)}\n</script>`
      )
      .join("\n");
    if (unreferenced) {
      html = /<\/body>/i.test(html)
        ? html.replace(/<\/body>/i, `${unreferenced}\n</body>`)
        : `${html}\n${unreferenced}`;
    }
  }

  return html;
}

export const IDE_PREVIEW_BRIDGE_CHANNEL = "lexed-code-preview-v1";

const PREVIEW_ERROR_BRIDGE = `<script>
(() => {
  const channel = "${IDE_PREVIEW_BRIDGE_CHANNEL}";
  const makeMemStorage = () => {
    const store = Object.create(null);
    return {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, String(k)) ? store[String(k)] : null),
      setItem: (k, v) => { store[String(k)] = String(v); },
      removeItem: (k) => { delete store[String(k)]; },
      clear: () => { for (const k of Object.keys(store)) delete store[k]; },
      key: (i) => Object.keys(store)[i] ?? null,
      get length() { return Object.keys(store).length; },
    };
  };
  for (const name of ["localStorage", "sessionStorage"]) {
    try {
      void window[name];
    } catch (_) {
      try {
        Object.defineProperty(window, name, { configurable: true, value: makeMemStorage() });
      } catch (_) {}
    }
  }
  const formatValue = (item) => {
    if (typeof item === "string") return item;
    if (item instanceof Error) return item.stack || item.message || String(item);
    if (item === null || typeof item !== "object") return String(item);
    try {
      const seen = new WeakSet();
      return JSON.stringify(item, (_k, v) => {
        if (typeof v === "object" && v !== null) {
          if (seen.has(v)) return "[Circular]";
          seen.add(v);
        }
        return v;
      });
    } catch (_) {
      return Object.prototype.toString.call(item);
    }
  };
  const sendConsole = (level, args) => {
    try {
      const text = args.map(formatValue).join(" ").slice(0, 1200);
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const timestamp = pad(now.getHours()) + ":" + pad(now.getMinutes()) + ":" + pad(now.getSeconds());
      window.parent.postMessage({
        channel,
        type: "console",
        level,
        message: text,
        timestamp,
      }, "*");
      return text;
    } catch (_) {
      return "";
    }
  };
  const sendError = (message, stack) => {
    try {
      window.parent.postMessage({
        channel,
        type: "runtime_error",
        message: String(message || "Runtime error").slice(0, 600),
        stack: String(stack || "").slice(0, 2000),
      }, "*");
    } catch (_) {}
  };
  window.addEventListener("error", (event) => {
    const msg = event.message || "Uncaught script error";
    const stk = event.error && event.error.stack ? event.error.stack : (event.filename || "") + ":" + (event.lineno || 0);
    sendConsole("error", [msg]);
    sendError(msg, stk);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const msg = reason && reason.message ? reason.message : String(reason || "Unhandled promise rejection");
    const stk = reason && reason.stack ? reason.stack : "";
    sendConsole("error", [msg]);
    sendError(msg, stk);
  });
  for (const level of ["log", "info", "warn", "error"]) {
    const orig = console[level];
    console[level] = function(...args) {
      const text = sendConsole(level, args);
      if (level === "error" && text) {
        sendError(text, "");
      }
      if (typeof orig === "function") {
        return orig.apply(this, args);
      }
    };
  }
})();
</script>`;

export function buildIdePreviewHtml(files: LexedCodeFile[]): string {
  const bundled = bundleProjectToSingleHtml(files).replace(
    /<link\b[^>]*href=["']https?:\/\/fonts\.(?:googleapis|gstatic)\.com[^"']*["'][^>]*>/gi,
    ""
  );
  return /<head\b[^>]*>/i.test(bundled)
    ? bundled.replace(/<head\b[^>]*>/i, opening => `${opening}${PREVIEW_ERROR_BRIDGE}`)
    : `${PREVIEW_ERROR_BRIDGE}\n${bundled}`;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function fileContentToBytes(content: string, encoder: TextEncoder): Uint8Array {
  const dataUriMatch = content.match(/^data:image\/[a-z0-9.+-]+;base64,([\s\S]+)$/i);
  if (dataUriMatch) {
    const cleanB64 = dataUriMatch[1].replace(/\s+/g, "");
    const bin = atob(cleanB64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return encoder.encode(content);
}

export function createZipArchive(
  files: Array<{ path: string; content: string }>
): Uint8Array {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(normalizeRelPath(file.path));
    const dataBytes = fileContentToBytes(file.content, encoder);
    const crc = crc32(dataBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true); // UTF-8
    localView.setUint16(8, 0, true); // store
    localView.setUint16(10, 0, true);
    localView.setUint16(12, 0, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, dataBytes.length, true);
    localView.setUint32(22, dataBytes.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint16(12, 0, true);
    centralView.setUint16(14, 0, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, dataBytes.length, true);
    centralView.setUint32(24, dataBytes.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localChunks.push(localHeader, dataBytes);
    centralChunks.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, files.length, true);
  eocdView.setUint16(10, files.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);
  eocdView.setUint16(20, 0, true);

  const totalBytes = offset + centralSize + eocd.length;
  const archive = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const chunk of localChunks) {
    archive.set(chunk, cursor);
    cursor += chunk.length;
  }
  for (const chunk of centralChunks) {
    archive.set(chunk, cursor);
    cursor += chunk.length;
  }
  archive.set(eocd, cursor);
  return archive;
}
