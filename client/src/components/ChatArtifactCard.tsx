import { Check, Code2, Copy, Download, Eye, LayoutTemplate, Loader2 } from "lucide-react";
import { useState } from "react";
import type { ExtractedChatArtifact } from "@/lib/artifacts";

type ChatArtifactCardProps = {
  artifact: ExtractedChatArtifact;
  buildSrcDoc: (html: string) => string;
  isGenerating?: boolean;
  onOpenInCanvas?: (html: string) => void;
};

export function ChatArtifactCard({
  artifact,
  buildSrcDoc,
  isGenerating = false,
  onOpenInCanvas,
}: ChatArtifactCardProps) {
  const [view, setView] = useState<"preview" | "code">("preview");
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(artifact.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard write restrictions
    }
  };

  const handleDownload = () => {
    const ext = artifact.kind === "svg" ? "svg" : "html";
    const mime = artifact.kind === "svg" ? "image/svg+xml" : "text/html";
    const blob = new Blob([artifact.code], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${artifact.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "lexed-artifact"}.${ext}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="artifact-card" aria-label={`Artifact: ${artifact.title}`}>
      <header className="artifact-card-head">
        <div className="artifact-card-title">
          <LayoutTemplate size={14} />
          <div className="artifact-card-copy">
            <strong>{artifact.title}</strong>
            <span>{artifact.kind.toUpperCase()} artifact</span>
          </div>
        </div>

        <div className="artifact-card-actions">
          <div className="artifact-card-tabs" role="tablist" aria-label="Artifact view">
            <button
              type="button"
              role="tab"
              aria-selected={view === "preview"}
              className={view === "preview" ? "active" : ""}
              onClick={() => setView("preview")}
            >
              <Eye size={12} /> Preview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "code"}
              className={view === "code" ? "active" : ""}
              onClick={() => setView("code")}
            >
              <Code2 size={12} /> Code
            </button>
          </div>

          <button
            type="button"
            className="artifact-action-btn"
            onClick={() => void handleCopy()}
            title="Copy source code"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>

          <button
            type="button"
            className="artifact-action-btn"
            onClick={handleDownload}
            title="Download artifact"
          >
            <Download size={12} />
          </button>

          {onOpenInCanvas && (
            <button
              type="button"
              className="artifact-action-btn primary"
              onClick={() => onOpenInCanvas(artifact.previewHtml)}
              title="Open in Canvas editor"
            >
              <LayoutTemplate size={12} />
              <span>Open in Canvas</span>
            </button>
          )}
        </div>
      </header>

      {isGenerating ? (
        <div className="artifact-card-loading">
          <Loader2 size={15} className="spin" />
          <span>Building live artifact…</span>
        </div>
      ) : view === "preview" ? (
        <div className="artifact-card-preview">
          <iframe
            title={artifact.title}
            srcDoc={buildSrcDoc(artifact.previewHtml)}
            sandbox="allow-scripts"
          />
        </div>
      ) : (
        <pre className="artifact-card-code">
          <code>{artifact.code}</code>
        </pre>
      )}
    </section>
  );
}
