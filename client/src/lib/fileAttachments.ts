import {
  LEXED_MAX_ATTACHMENTS,
  LEXED_MAX_ATTACHMENT_TEXT_CHARS,
  normalizeAttachmentMimeType,
  type LexedAttachment,
} from "@shared/attachments";
import { formatGlbPromptContext, parseGlbManifest } from "@/lib/glbInspector";

const TEXT_EXTENSIONS = new Set([
  "txt", "csv", "tsv", "md", "markdown", "json", "jsonl", "js", "jsx", "mjs", "cjs",
  "ts", "tsx", "html", "htm", "css", "scss", "less", "lua", "luau", "py", "rb", "go",
  "rs", "java", "kt", "swift", "c", "cpp", "h", "hpp", "cs", "php", "sql", "xml",
  "yaml", "yml", "toml", "ini", "env", "sh", "bash", "zsh", "svg", "log",
]);

function getExtension(name: string): string {
  const parts = name.toLowerCase().split(".");
  return parts.length > 1 ? parts[parts.length - 1] : "";
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Could not read file."));
    reader.readAsDataURL(blob);
  });
}

async function prepareImageAttachment(file: File): Promise<{
  mimeType: string;
  dataBase64: string;
  previewUrl: string;
}> {
  const rawMime = normalizeAttachmentMimeType(file.type, "image", file.name);
  const originalDataUrl = await readAsDataUrl(file);
  const originalBase64 = originalDataUrl.split(",")[1] ?? "";

  const shouldOptimize =
    rawMime !== "image/gif" && (file.size > 1_800_000 || rawMime === "image/png" && file.size > 900_000);

  if (!shouldOptimize || typeof document === "undefined") {
    return {
      mimeType: rawMime,
      dataBase64: originalBase64,
      previewUrl: originalDataUrl,
    };
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = originalDataUrl;
    });
    const maxEdge = 2048;
    const scale = Math.min(1, maxEdge / Math.max(img.width || 1, img.height || 1));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return { mimeType: rawMime, dataBase64: originalBase64, previewUrl: originalDataUrl };
    }
    ctx.drawImage(img, 0, 0, width, height);
    const outMime = rawMime === "image/png" ? "image/png" : "image/jpeg";
    const optimizedDataUrl = canvas.toDataURL(outMime, 0.88);
    const optimizedBase64 = optimizedDataUrl.split(",")[1] ?? originalBase64;
    if (optimizedBase64.length < originalBase64.length || scale < 1) {
      return {
        mimeType: outMime,
        dataBase64: optimizedBase64,
        previewUrl: optimizedDataUrl,
      };
    }
  } catch {
    // Fallback to raw image payload if canvas resize fails
  }

  return {
    mimeType: rawMime,
    dataBase64: originalBase64,
    previewUrl: originalDataUrl,
  };
}

async function extractDocxText(buffer: ArrayBuffer): Promise<string> {
  try {
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    let offset = 0;

    while (offset + 30 <= bytes.length) {
      const sig = view.getUint32(offset, true);
      if (sig !== 0x04034b50) break;
      const compression = view.getUint16(offset + 8, true);
      const compressedSize = view.getUint32(offset + 18, true);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);
      const nameStart = offset + 30;
      const dataStart = nameStart + nameLen + extraLen;
      const fileName = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen));

      const dataEnd = compressedSize > 0 ? dataStart + compressedSize : bytes.length;
      if (fileName === "word/document.xml" && compressedSize > 0 && dataEnd <= bytes.length) {
        const entryBytes = bytes.subarray(dataStart, dataEnd);
        let xmlText = "";
        if (compression === 0) {
          xmlText = new TextDecoder().decode(entryBytes);
        } else if (compression === 8 && typeof DecompressionStream !== "undefined") {
          const stream = new Blob([entryBytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
          xmlText = await new Response(stream).text();
        }
        if (xmlText) {
          return xmlText
            .replace(/<\/w:p>/g, "\n")
            .replace(/<w:tab\/>/g, "\t")
            .replace(/<[^>]+>/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/[ \t]{2,}/g, " ")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
            .slice(0, LEXED_MAX_ATTACHMENT_TEXT_CHARS);
        }
      }
      if (compressedSize === 0) break;
      offset = dataEnd;
    }
  } catch {
    // Graceful fallback below
  }
  return "";
}

export async function readSelectedFilesToAttachments(
  files: FileList | File[],
  existingCount = 0
): Promise<{
  attachments: LexedAttachment[];
  glbManifestContext: string | null;
  warnings: string[];
}> {
  const list = Array.from(files).slice(0, Math.max(0, LEXED_MAX_ATTACHMENTS - existingCount));
  const attachments: LexedAttachment[] = [];
  const warnings: string[] = [];
  let glbManifestContext: string | null = null;

  for (const file of list) {
    const ext = getExtension(file.name);
    const mime = (file.type || "").toLowerCase();

    if (
      mime.startsWith("image/") ||
      ["png", "jpg", "jpeg", "webp", "gif"].includes(ext)
    ) {
      if (file.size > 20_000_000) {
        warnings.push(`${file.name} exceeds 20 MB limit.`);
        continue;
      }
      const prepared = await prepareImageAttachment(file);
      attachments.push({
        id: crypto.randomUUID(),
        name: file.name,
        mimeType: prepared.mimeType,
        size: file.size,
        kind: "image",
        dataBase64: prepared.dataBase64,
        previewUrl: prepared.previewUrl,
      });
      continue;
    }

    if (mime === "application/pdf" || ext === "pdf") {
      if (file.size > 10_000_000) {
        warnings.push(`${file.name} exceeds 10 MB PDF limit.`);
        continue;
      }
      const dataUrl = await readAsDataUrl(file);
      const base64 = dataUrl.split(",")[1] ?? "";
      attachments.push({
        id: crypto.randomUUID(),
        name: file.name,
        mimeType: "application/pdf",
        size: file.size,
        kind: "pdf",
        dataBase64: base64,
      });
      continue;
    }

    if (ext === "glb") {
      try {
        const buffer = await file.arrayBuffer();
        const manifest = parseGlbManifest(buffer, file.name);
        const formatted = formatGlbPromptContext(manifest);
        glbManifestContext = formatted;
        attachments.push({
          id: crypto.randomUUID(),
          name: file.name,
          mimeType: "model/gltf-binary",
          size: file.size,
          kind: "glb",
          textContent: formatted,
        });
      } catch (err) {
        warnings.push(
          err instanceof Error ? `${file.name}: ${err.message}` : `Could not parse ${file.name}.`
        );
      }
      continue;
    }

    if (ext === "docx") {
      const buffer = await file.arrayBuffer();
      const extracted = await extractDocxText(buffer);
      attachments.push({
        id: crypto.randomUUID(),
        name: file.name,
        mimeType: mime || "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        size: file.size,
        kind: "text",
        textContent:
          extracted ||
          `[Document ${file.name} uploaded (${file.size} bytes), but plain text could not be extracted.]`,
      });
      continue;
    }

    if (
      mime.startsWith("text/") ||
      mime === "application/json" ||
      mime === "application/javascript" ||
      mime === "application/xml" ||
      TEXT_EXTENSIONS.has(ext)
    ) {
      const rawText = await file.text();
      attachments.push({
        id: crypto.randomUUID(),
        name: file.name,
        mimeType: mime || "text/plain",
        size: file.size,
        kind: "text",
        textContent: rawText.slice(0, LEXED_MAX_ATTACHMENT_TEXT_CHARS),
      });
      continue;
    }

    // Fallback for unrecognized small documents
    try {
      const text = await file.text();
      const printableRatio = text.length
        ? (text.match(/[\x20-\x7E\r\n\t]/g)?.length ?? 0) / text.length
        : 0;
      attachments.push({
        id: crypto.randomUUID(),
        name: file.name,
        mimeType: mime || "application/octet-stream",
        size: file.size,
        kind: "text",
        textContent:
          printableRatio > 0.75
            ? text.slice(0, LEXED_MAX_ATTACHMENT_TEXT_CHARS)
            : `[Binary file ${file.name} (${mime || "unknown type"}, ${file.size} bytes)]`,
      });
    } catch {
      warnings.push(`Could not read ${file.name}.`);
    }
  }

  return { attachments, glbManifestContext, warnings };
}
