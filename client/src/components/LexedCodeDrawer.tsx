import { AnimatePresence, motion } from "framer-motion";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Eye,
  FileCode2,
  FolderTree,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  SplitSquareHorizontal,
  Terminal,
  Trash2,
  TriangleAlert,
  WandSparkles,
  X,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type {
  IdeConsoleEntry,
  LexedCodeCommandItem,
  LexedCodeFile,
} from "@shared/lexedCode";
import {
  IDE_PREVIEW_BRIDGE_CHANNEL,
  buildIdePreviewHtml,
  bundleProjectToSingleHtml,
  createZipArchive,
} from "@/lib/codeBundler";
import { summarizeCommandCounts } from "@/lib/topicSummary";

type IdeRuntimeError = {
  message: string;
  stack: string;
  consoleLogs?: string[];
};

type ViewMode = "split" | "code" | "preview";
type EditorMode = "edit" | "highlight";

function highlightMonochromeLine(line: string) {
  const tokenRegex =
    /(\/\/.*$|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|class|export|import|from|if|else|for|while|switch|case|break|async|await|new|try|catch|throw|true|false|null|undefined|typeof|interface|type)\b|\b\d+(?:\.\d+)?\b)/g;

  const parts: Array<{ text: string; kind: "plain" | "kw" | "str" | "num" | "cmt" }> = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ text: line.slice(lastIndex, match.index), kind: "plain" });
    }
    const token = match[0];
    let kind: "kw" | "str" | "num" | "cmt" = "kw";
    if (token.startsWith("//") || token.startsWith("/*")) kind = "cmt";
    else if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) kind = "str";
    else if (/^\d/.test(token)) kind = "num";
    parts.push({ text: token, kind });
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < line.length) {
    parts.push({ text: line.slice(lastIndex), kind: "plain" });
  }

  return parts.map((part, idx) => (
    <Fragment key={idx}>
      {part.kind === "plain" ? (
        part.text
      ) : (
        <span className={`mono-tok-${part.kind}`}>{part.text}</span>
      )}
    </Fragment>
  ));
}

function checkClientCodeDiagnostics(
  files: LexedCodeFile[],
  activeFile: LexedCodeFile | null
): string[] {
  if (!activeFile) return [];
  const issues: string[] = [];
  const lower = activeFile.path.toLowerCase();

  if (/\.(?:js|mjs)$/i.test(lower)) {
    const src = activeFile.content;
    if (/^\s*(?:export\s+)?interface\s+[A-Za-z_$][\w$]*\s*\{/m.test(src)) {
      issues.push(`${activeFile.path}: TypeScript 'interface' detected in .js file.`);
    }
    try {
      const transformed = src
        .replace(/(^|[\n;])[ \t]*import\s+["'][^"']+["']\s*;?/g, "$1;")
        .replace(/(^|[\n;])[ \t]*import\s+[\s\S]*?\s+from\s+["'][^"']+["']\s*;?/g, "$1;")
        .replace(/(^|[\n;])[ \t]*export\s+\{[\s\S]*?\}\s*(?:from\s+["'][^"']+["'])?\s*;?/g, "$1;")
        .replace(/(^|[\n;])[ \t]*export\s+\*\s+from\s+["'][^"']+["']\s*;?/g, "$1;")
        .replace(/(^|[\n;])[ \t]*export[ \t]+default[ \t]+((?:async[ \t]+)?(?:function\*?|class))/g, "$1$2")
        .replace(/(^|[\n;])[ \t]*export[ \t]+default[ \t]+/g, "$1void ")
        .replace(/(^|[\n;])[ \t]*export[ \t]+(?=(?:async[ \t]+)?function\*?\b|class\b|const\b|let\b|var\b)/g, "$1");
      if (/\bawait\b/.test(transformed)) {
        new Function(`return (async () => {\n${transformed}\n});`);
      } else {
        new Function(transformed);
      }
    } catch (err) {
      issues.push(
        `${activeFile.path}: ${err instanceof Error ? err.message : "Syntax error"}`
      );
    }
  } else if (/\.(?:html|htm)$/i.test(lower)) {
    const fileSet = new Set(files.map(f => f.path.replace(/^\.?\//, "")));
    const scriptOpens = (activeFile.content.match(/<script\b/gi) || []).length;
    const scriptCloses = (activeFile.content.match(/<\/script>/gi) || []).length;
    if (scriptOpens !== scriptCloses) {
      issues.push(`${activeFile.path}: mismatched <script> tags (${scriptOpens} vs ${scriptCloses}).`);
    }
    const refRe = /<(?:script\b[^>]*\bsrc|link\b[^>]*\bhref)=["']([^"']+)["']/gi;
    let m: RegExpExecArray | null;
    while ((m = refRe.exec(activeFile.content))) {
      const clean = m[1].split(/[?#]/)[0].replace(/^\.?\//, "").trim();
      if (clean && !/^(?:https?:|data:|blob:|mailto:|#)/i.test(clean) && !fileSet.has(clean)) {
        issues.push(`${activeFile.path}: missing referenced asset "${m[1]}".`);
      }
    }
  }
  return issues.slice(0, 3);
}

function triggerDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LexedCodeDrawer({
  open,
  projectTitle,
  files,
  commands = [],
  onClose,
  onAutoFix,
  autoFixing,
  onUpdateFile,
  onCreateFile,
  onDeleteFile,
  onIteratePrompt,
  isBuilding,
}: {
  open: boolean;
  projectTitle: string;
  files: LexedCodeFile[];
  commands?: LexedCodeCommandItem[];
  onClose: () => void;
  onAutoFix: (error: IdeRuntimeError) => Promise<void>;
  autoFixing: boolean;
  onUpdateFile?: (path: string, content: string) => void;
  onCreateFile?: (path: string) => void;
  onDeleteFile?: (path: string) => void;
  onIteratePrompt?: (instruction: string) => Promise<void>;
  isBuilding?: boolean;
}) {
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [editorMode, setEditorMode] = useState<EditorMode>("edit");
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<IdeRuntimeError | null>(null);
  const [consoleEntries, setConsoleEntries] = useState<IdeConsoleEntry[]>([]);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const [previewFiles, setPreviewFiles] = useState<LexedCodeFile[]>(files);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [iterateInput, setIterateInput] = useState("");
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findMatchIdx, setFindMatchIdx] = useState(0);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const cmdSummary = useMemo(() => summarizeCommandCounts(commands), [commands]);

  useEffect(() => {
    if (!files.length) {
      setSelectedPath("");
      return;
    }
    if (!files.some(file => file.path === selectedPath)) {
      setSelectedPath(files[0].path);
    }
  }, [files, selectedPath]);

  // Debounce live preview compilation while editing so typing stays fluid
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPreviewFiles(files);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [files]);

  useEffect(() => {
    setRuntimeError(null);
    setConsoleEntries([]);
  }, [previewKey]);

  useEffect(() => {
    setRuntimeError(null);
  }, [files]);

  useEffect(() => {
    if (!open) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        channel?: string;
        type?: string;
        level?: string;
        message?: string;
        stack?: string;
        timestamp?: string;
      } | null;
      if (!data || data.channel !== IDE_PREVIEW_BRIDGE_CHANNEL) {
        return;
      }
      if (data.type === "runtime_error" && data.message) {
        setRuntimeError({
          message: data.message,
          stack: data.stack || "",
        });
        return;
      }
      if (data.type === "console" && typeof data.message === "string") {
        const level: IdeConsoleEntry["level"] =
          data.level === "warn" || data.level === "error" || data.level === "info"
            ? data.level
            : "log";
        setConsoleEntries(prev => [
          ...prev.slice(-119),
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            level,
            message: data.message ?? "",
            timestamp: data.timestamp || "--:--:--",
          },
        ]);
        if (level === "error") {
          setConsoleOpen(true);
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [open]);

  const activeFile = useMemo(
    () => files.find(file => file.path === selectedPath) ?? files[0] ?? null,
    [files, selectedPath]
  );

  const staticDiagnostics = useMemo(
    () => checkClientCodeDiagnostics(files, activeFile),
    [files, activeFile]
  );

  const findMatches = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q || !activeFile) return [] as Array<{ index: number; line: number }>;
    const content = activeFile.content.toLowerCase();
    const matches: Array<{ index: number; line: number }> = [];
    let pos = 0;
    while (matches.length < 200) {
      const idx = content.indexOf(q, pos);
      if (idx === -1) break;
      const line = activeFile.content.slice(0, idx).split("\n").length;
      matches.push({ index: idx, line });
      pos = idx + Math.max(1, q.length);
    }
    return matches;
  }, [findQuery, activeFile]);

  const jumpToMatch = (matchIdx: number) => {
    if (!findMatches.length || !activeFile) return;
    const wrapped = ((matchIdx % findMatches.length) + findMatches.length) % findMatches.length;
    setFindMatchIdx(wrapped);
    const target = findMatches[wrapped];
    if (editorMode === "edit" && textareaRef.current) {
      const ta = textareaRef.current;
      ta.focus();
      ta.setSelectionRange(target.index, target.index + findQuery.trim().length);
      const lineHeight = 17.8;
      ta.scrollTop = Math.max(0, (target.line - 4) * lineHeight);
      if (gutterRef.current) gutterRef.current.scrollTop = ta.scrollTop;
    }
  };

  const previewHtml = useMemo(() => buildIdePreviewHtml(previewFiles), [previewFiles]);

  const slugName = useMemo(
    () =>
      (projectTitle || "lexed-project")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "lexed-project",
    [projectTitle]
  );

  const errorLogCount = useMemo(
    () => consoleEntries.filter(entry => entry.level === "error").length,
    [consoleEntries]
  );

  const formattedConsoleContext = useMemo(
    () =>
      consoleEntries
        .slice(-20)
        .map(entry => `[${entry.level.toUpperCase()} ${entry.timestamp}] ${entry.message}`),
    [consoleEntries]
  );

  const triggerAutoFix = () => {
    const fallbackError =
      runtimeError ??
      (() => {
        const firstErr = [...consoleEntries].reverse().find(entry => entry.level === "error");
        if (firstErr) return { message: firstErr.message, stack: "" };
        if (staticDiagnostics.length) return { message: staticDiagnostics.join(" | "), stack: "" };
        return null;
      })();
    if (!fallbackError) return;
    void onAutoFix({
      ...fallbackError,
      consoleLogs: formattedConsoleContext,
    });
  };

  const copyActiveFile = async () => {
    if (!activeFile) return;
    await navigator.clipboard.writeText(activeFile.content).catch(() => undefined);
    setCopiedPath(activeFile.path);
    window.setTimeout(() => setCopiedPath(null), 1600);
  };

  const downloadZip = () => {
    const bytes = createZipArchive(
      files.map(file => ({ path: file.path, content: file.content }))
    );
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer;
    triggerDownload(
      new Blob([buffer], { type: "application/zip" }),
      `${slugName}.zip`
    );
  };

  const downloadSingleHtml = () => {
    const bundled = bundleProjectToSingleHtml(files);
    triggerDownload(
      new Blob([bundled], { type: "text/html;charset=utf-8" }),
      `${slugName}.html`
    );
  };

  const handleEditorKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!activeFile || !onUpdateFile) return;
    if (event.key === "Tab") {
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const value = activeFile.content;
      const nextValue = `${value.slice(0, start)}  ${value.slice(end)}`;
      onUpdateFile(activeFile.path, nextValue);
      window.requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = start + 2;
          textareaRef.current.selectionEnd = start + 2;
        }
      });
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      setPreviewFiles(files);
      setRuntimeError(null);
      setConsoleEntries([]);
      setPreviewKey(k => k + 1);
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      setFindOpen(true);
      window.requestAnimationFrame(() => findInputRef.current?.focus());
    }
  };

  const submitNewFile = (event: React.FormEvent) => {
    event.preventDefault();
    const cleaned = newFileName.trim().replace(/^\/+/, "");
    if (!cleaned || !onCreateFile) return;
    onCreateFile(cleaned);
    setSelectedPath(cleaned);
    setNewFileName("");
    setNewFileOpen(false);
  };

  const submitIteratePrompt = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = iterateInput.trim();
    if (!text || !onIteratePrompt || isBuilding) return;
    setIterateInput("");
    await onIteratePrompt(text);
  };

  const lineCount = activeFile ? activeFile.content.split("\n").length : 0;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="ide-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.section
            className="ide-drawer"
            aria-label="Lexed Code Split-Pane IDE"
            initial={{ y: 20, opacity: 0, scale: 0.985 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 20, opacity: 0, scale: 0.985 }}
            onClick={event => event.stopPropagation()}
          >
            <header className="ide-topbar">
              <div className="ide-brand">
                <Code2 size={15} />
                <div>
                  <strong>{projectTitle || "Lexed Code IDE"}</strong>
                  <small className="tabular-nums">
                    {files.length} file{files.length === 1 ? "" : "s"} · Live Editable Sandbox
                  </small>
                </div>
              </div>

              <div className="ide-view-tabs" role="tablist" aria-label="IDE View Mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === "split"}
                  className={viewMode === "split" ? "active" : ""}
                  onClick={() => setViewMode("split")}
                >
                  <SplitSquareHorizontal size={13} /> Split
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === "code"}
                  className={viewMode === "code" ? "active" : ""}
                  onClick={() => setViewMode("code")}
                >
                  <Code2 size={13} /> Code
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === "preview"}
                  className={viewMode === "preview" ? "active" : ""}
                  onClick={() => setViewMode("preview")}
                >
                  <Play size={13} /> Preview
                </button>
              </div>

              <div className="ide-actions">
                {commands.length > 0 && (
                  <button
                    type="button"
                    className={`ide-action-btn tabular-nums ${cmdSummary.errors > 0 ? "has-errors" : ""} ${commandsOpen ? "active" : ""}`}
                    onClick={() => setCommandsOpen(v => !v)}
                    aria-expanded={commandsOpen}
                    title="Inspect commands run during this build"
                  >
                    <Terminal size={13} />
                    <span>
                      {cmdSummary.ran} cmd{cmdSummary.ran === 1 ? "" : "s"}
                      {cmdSummary.errors > 0 ? ` · ${cmdSummary.errors} err` : ""}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="ide-action-btn"
                  onClick={() => void copyActiveFile()}
                  disabled={!activeFile}
                >
                  {copiedPath === activeFile?.path ? <Check size={13} /> : <Copy size={13} />}
                  {copiedPath === activeFile?.path ? "Copied" : "Copy"}
                </button>
                <button
                  type="button"
                  className="ide-action-btn"
                  onClick={downloadSingleHtml}
                  disabled={!files.length}
                >
                  <FileCode2 size={13} /> Bundle HTML
                </button>
                <button
                  type="button"
                  className="lexed-white-cta"
                  onClick={downloadZip}
                  disabled={!files.length}
                >
                  <Archive size={13} /> Download ZIP
                </button>
                <button
                  type="button"
                  className="glass-icon small"
                  onClick={onClose}
                  aria-label="Close IDE drawer"
                >
                  <X size={15} />
                </button>
              </div>
            </header>

            {commandsOpen && commands.length > 0 && (
              <div className="ide-commands-tray" aria-label="Build Command Log">
                <div className="ide-commands-head tabular-nums">
                  <span>
                    Ran {cmdSummary.ran} command{cmdSummary.ran === 1 ? "" : "s"}
                    {cmdSummary.errors > 0
                      ? ` · ${cmdSummary.errors} error command${cmdSummary.errors === 1 ? "" : "s"}`
                      : " · 0 errors"}
                  </span>
                  <button
                    type="button"
                    className="ide-mini-icon-btn"
                    onClick={() => setCommandsOpen(false)}
                    aria-label="Close command log"
                  >
                    <X size={11} />
                  </button>
                </div>
                <div className="lexed-cmd-rows">
                  {commands.map(cmd => (
                    <div key={cmd.id} className={`lexed-cmd-row ${cmd.status}`}>
                      <span className="lexed-cmd-icon" aria-hidden="true">
                        {cmd.status === "success" ? (
                          <Check size={11} />
                        ) : cmd.status === "error" ? (
                          <TriangleAlert size={11} />
                        ) : (
                          <Loader2 size={11} className="spin" />
                        )}
                      </span>
                      <div className="lexed-cmd-copy">
                        <code>{cmd.command}</code>
                        {cmd.detail && <small>{cmd.detail}</small>}
                      </div>
                      <div className="lexed-cmd-meta tabular-nums">
                        {typeof cmd.durationMs === "number" && <span>{cmd.durationMs}ms</span>}
                        <span className={`lexed-cmd-label ${cmd.status}`}>
                          {cmd.status === "error" ? "error" : cmd.status === "running" ? "running" : "passed"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className={`ide-workspace mode-${viewMode}`}>
              <aside className="ide-file-tree" aria-label="Project File Tree">
                <div className="ide-pane-label">
                  <span>
                    <FolderTree size={12} /> Files
                  </span>
                  {onCreateFile && (
                    <button
                      type="button"
                      className="ide-mini-icon-btn"
                      onClick={() => setNewFileOpen(v => !v)}
                      title="New file"
                      aria-label="Create new file"
                    >
                      <Plus size={12} />
                    </button>
                  )}
                </div>

                {newFileOpen && onCreateFile && (
                  <form className="ide-new-file-form" onSubmit={submitNewFile}>
                    <input
                      type="text"
                      value={newFileName}
                      onChange={event => setNewFileName(event.target.value)}
                      placeholder="e.g. utils.js"
                      autoFocus
                    />
                    <button type="submit" disabled={!newFileName.trim()}>
                      Add
                    </button>
                  </form>
                )}

                <div className="ide-tree-list">
                  {files.map(file => (
                    <div
                      key={file.path}
                      className={`ide-tree-row ${
                        activeFile?.path === file.path ? "active" : ""
                      }`}
                    >
                      <button
                        type="button"
                        className={`ide-tree-item ${
                          activeFile?.path === file.path ? "active" : ""
                        }`}
                        onClick={() => setSelectedPath(file.path)}
                      >
                        <FileCode2 size={13} />
                        <span>{file.path}</span>
                        {file.worker && (
                          <small>
                            {file.worker.replace("Subagent ", "S").replace("Worker ", "W")}
                          </small>
                        )}
                      </button>
                      {onDeleteFile && files.length > 1 && (
                        <button
                          type="button"
                          className="ide-tree-delete"
                          onClick={() => onDeleteFile(file.path)}
                          aria-label={`Delete ${file.path}`}
                          title={`Delete ${file.path}`}
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </aside>

              {viewMode !== "preview" && (
                <div className="ide-code-pane">
                  <div className="ide-pane-label">
                    <span>{activeFile?.path || "No file selected"}</span>
                    <div className="ide-pane-tools">
                      {activeFile && (
                        <button
                          type="button"
                          className={`ide-diag-status ${staticDiagnostics.length ? "warn" : "ok"}`}
                          onClick={staticDiagnostics.length ? triggerAutoFix : undefined}
                          disabled={staticDiagnostics.length > 0 && autoFixing}
                          title={
                            staticDiagnostics.length
                              ? staticDiagnostics.join("\n")
                              : "Syntax & asset checks passed"
                          }
                        >
                          {staticDiagnostics.length ? (
                            <>
                              <TriangleAlert size={10} />
                              {autoFixing ? "Fixing…" : `${staticDiagnostics.length} issue · Fix`}
                            </>
                          ) : (
                            <>
                              <Check size={10} /> Valid
                            </>
                          )}
                        </button>
                      )}
                      <small className="tabular-nums">
                        {activeFile ? `${lineCount} lines · ${activeFile.language}` : ""}
                      </small>
                      {activeFile && (
                        <button
                          type="button"
                          className={`ide-mini-icon-btn ${findOpen ? "active" : ""}`}
                          onClick={() => {
                            setFindOpen(v => !v);
                            if (!findOpen) window.requestAnimationFrame(() => findInputRef.current?.focus());
                          }}
                          title="Find in file (Ctrl/Cmd+F)"
                          aria-label="Find in file"
                        >
                          <Search size={11} />
                        </button>
                      )}
                      {onUpdateFile && activeFile && (
                        <div className="ide-editor-toggle" role="group" aria-label="Editor View">
                          <button
                            type="button"
                            className={editorMode === "edit" ? "active" : ""}
                            onClick={() => setEditorMode("edit")}
                          >
                            <Pencil size={10} /> Edit
                          </button>
                          <button
                            type="button"
                            className={editorMode === "highlight" ? "active" : ""}
                            onClick={() => setEditorMode("highlight")}
                          >
                            <Eye size={10} /> View
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {findOpen && activeFile && (
                    <div className="ide-find-bar" role="search" aria-label="Find in active file">
                      <Search size={12} />
                      <input
                        ref={findInputRef}
                        type="text"
                        value={findQuery}
                        onChange={e => {
                          setFindQuery(e.target.value);
                          setFindMatchIdx(0);
                        }}
                        onKeyDown={e => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            jumpToMatch(e.shiftKey ? findMatchIdx - 1 : findMatchIdx + 1);
                          } else if (e.key === "Escape") {
                            setFindOpen(false);
                          }
                        }}
                        placeholder="Find in file…"
                      />
                      <span className="ide-find-count tabular-nums">
                        {findMatches.length
                          ? `${(findMatchIdx % findMatches.length) + 1}/${findMatches.length}`
                          : "0/0"}
                      </span>
                      <button
                        type="button"
                        className="ide-mini-icon-btn"
                        disabled={!findMatches.length}
                        onClick={() => jumpToMatch(findMatchIdx - 1)}
                        aria-label="Previous match"
                      >
                        <ChevronUp size={11} />
                      </button>
                      <button
                        type="button"
                        className="ide-mini-icon-btn"
                        disabled={!findMatches.length}
                        onClick={() => jumpToMatch(findMatchIdx + 1)}
                        aria-label="Next match"
                      >
                        <ChevronDown size={11} />
                      </button>
                      <button
                        type="button"
                        className="ide-mini-icon-btn"
                        onClick={() => setFindOpen(false)}
                        aria-label="Close find"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  )}

                  {activeFile && (activeFile.language === "image" || /^data:image\//i.test(activeFile.content)) ? (
                    <div className="flex flex-1 items-center justify-center p-6 bg-black/40 overflow-auto">
                      <figure className="max-w-full flex flex-col items-center gap-3">
                        <img
                          src={activeFile.content}
                          alt={activeFile.path}
                          referrerPolicy="no-referrer"
                          className="max-h-[440px] w-auto rounded-lg border border-white/15 object-contain shadow-lg"
                        />
                        <figcaption className="text-xs text-white/60 font-mono">
                          {activeFile.path} · Embedded AI Visual Asset
                        </figcaption>
                      </figure>
                    </div>
                  ) : editorMode === "edit" && onUpdateFile && activeFile ? (
                    <div className="ide-editor-wrap">
                      <div className="ide-editor-gutter tabular-nums" ref={gutterRef} aria-hidden="true">
                        {Array.from({ length: Math.max(1, lineCount) }, (_, idx) => (
                          <span key={idx}>{idx + 1}</span>
                        ))}
                      </div>
                      <textarea
                        ref={textareaRef}
                        className="ide-code-textarea"
                        value={activeFile.content}
                        onChange={event => onUpdateFile(activeFile.path, event.target.value)}
                        onKeyDown={handleEditorKeyDown}
                        onScroll={event => {
                          if (gutterRef.current) {
                            gutterRef.current.scrollTop = event.currentTarget.scrollTop;
                          }
                        }}
                        spellCheck={false}
                        autoCapitalize="off"
                        autoCorrect="off"
                        aria-label={`Edit ${activeFile.path}`}
                      />
                    </div>
                  ) : (
                    <div className="ide-code-scroll">
                      <pre className="ide-code-pre">
                        {(activeFile?.content || "").split("\n").map((line, index) => {
                          const isFindMatch =
                            findOpen &&
                            findQuery.trim().length > 0 &&
                            line.toLowerCase().includes(findQuery.trim().toLowerCase());
                          return (
                            <div
                              className={`ide-code-line ${isFindMatch ? "find-match" : ""}`}
                              key={index}
                            >
                              <span className="ide-line-no tabular-nums">{index + 1}</span>
                              <span className="ide-line-src">
                                {highlightMonochromeLine(line) || " "}
                              </span>
                            </div>
                          );
                        })}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {viewMode !== "code" && (
                <div className="ide-preview-pane">
                  <div className="ide-pane-label">
                    <span>Live Sandbox Preview</span>
                    <div className="ide-pane-tools">
                      <button
                        type="button"
                        className={`ide-reload-btn ${consoleOpen ? "active" : ""}`}
                        onClick={() => setConsoleOpen(openState => !openState)}
                      >
                        <Terminal size={11} />
                        Console
                        <span className="tabular-nums">({consoleEntries.length})</span>
                      </button>
                      <button
                        type="button"
                        className="ide-reload-btn"
                        onClick={() => {
                          setPreviewFiles(files);
                          setRuntimeError(null);
                          setConsoleEntries([]);
                          setPreviewKey(k => k + 1);
                        }}
                      >
                        <RefreshCw size={11} /> Reload
                      </button>
                    </div>
                  </div>

                  {runtimeError && (
                    <div className="ide-runtime-banner" role="alert">
                      <div className="ide-runtime-copy">
                        <TriangleAlert size={14} />
                        <div>
                          <strong>Runtime Error Detected</strong>
                          <small>{runtimeError.message}</small>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="lexed-white-cta"
                        disabled={autoFixing}
                        onClick={triggerAutoFix}
                      >
                        <WandSparkles size={12} />
                        {autoFixing ? "Auto-Fixing…" : "Auto-Fix Error"}
                      </button>
                    </div>
                  )}

                  <iframe
                    key={previewKey}
                    title="Lexed Code Live Sandbox Preview"
                    srcDoc={previewHtml}
                    sandbox="allow-scripts"
                    className="ide-preview-iframe"
                  />

                  <div className={`ide-console-shell ${consoleOpen ? "open" : ""}`}>
                    <div className="ide-console-bar">
                      <button
                        type="button"
                        className="ide-console-toggle"
                        onClick={() => setConsoleOpen(v => !v)}
                      >
                        <Terminal size={11} />
                        <span>Console</span>
                        <small className="tabular-nums">
                          {consoleEntries.length} log{consoleEntries.length === 1 ? "" : "s"}
                          {errorLogCount > 0 ? ` · ${errorLogCount} error${errorLogCount === 1 ? "" : "s"}` : ""}
                        </small>
                        {consoleOpen ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
                      </button>
                      <div className="ide-pane-tools">
                        {errorLogCount > 0 && !runtimeError && (
                          <button
                            type="button"
                            className="ide-reload-btn"
                            disabled={autoFixing}
                            onClick={triggerAutoFix}
                          >
                            <WandSparkles size={10} />
                            {autoFixing ? "Fixing…" : "Auto-Fix"}
                          </button>
                        )}
                        <button
                          type="button"
                          className="ide-reload-btn"
                          disabled={!consoleEntries.length}
                          onClick={() => setConsoleEntries([])}
                        >
                          Clear
                        </button>
                      </div>
                    </div>

                    {consoleOpen && (
                      <div className="ide-console-body" role="log" aria-live="polite">
                        {consoleEntries.length === 0 ? (
                          <div className="ide-console-empty">
                            Console output from your running preview appears here.
                          </div>
                        ) : (
                          consoleEntries.map(entry => (
                            <div key={entry.id} className={`ide-console-row level-${entry.level}`}>
                              <span className="ide-console-time tabular-nums">{entry.timestamp}</span>
                              <span className="ide-console-lvl">{entry.level.toUpperCase()}</span>
                              <span className="ide-console-msg">{entry.message}</span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {onIteratePrompt && files.length > 0 && (
              <form className="ide-iterate-bar" onSubmit={event => void submitIteratePrompt(event)}>
                <input
                  type="text"
                  value={iterateInput}
                  onChange={event => setIterateInput(event.target.value)}
                  placeholder="Ask Lexed Code to add a feature, fix a bug, or refactor this project…"
                  disabled={Boolean(isBuilding)}
                />
                <button
                  type="submit"
                  className="lexed-white-cta"
                  disabled={Boolean(isBuilding) || !iterateInput.trim()}
                >
                  <WandSparkles size={12} />
                  {isBuilding ? "Updating…" : "Apply Edit"}
                </button>
              </form>
            )}
          </motion.section>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
