import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Check, Clipboard, Download, FileCode2, FolderTree, LoaderCircle, Play, RefreshCw, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

type CodeTask = { id: string; title: string; targetFile: string; engine: "ai_studio" | "groq"; dependsOn: string[]; status: "pending" | "running" | "done" | "failed" | "blocked"; worker?: string };
type SwarmRequest = { id: string; prompt: string; model: string; glbMetadata?: string };
type SwarmEvent = { type: "swarm_event"; event: string; [key: string]: any };
type Props = { open: boolean; request: SwarmRequest | null; onClose: () => void };

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipFiles(files: Record<string, string>) {
  const encoder = new TextEncoder();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const write16 = (view: DataView, at: number, value: number) => view.setUint16(at, value, true);
  const write32 = (view: DataView, at: number, value: number) => view.setUint32(at, value, true);
  for (const [path, content] of Object.entries(files)) {
    const name = encoder.encode(path);
    const data = encoder.encode(content);
    const crc = crc32(data);
    const header = new Uint8Array(30 + name.length);
    const view = new DataView(header.buffer);
    write32(view, 0, 0x04034b50); write16(view, 4, 20); write16(view, 6, 0x0800); write16(view, 8, 0);
    write32(view, 14, crc); write32(view, 18, data.length); write32(view, 22, data.length); write16(view, 26, name.length); header.set(name, 30);
    local.push(header, data);
    const directory = new Uint8Array(46 + name.length);
    const centralView = new DataView(directory.buffer);
    write32(centralView, 0, 0x02014b50); write16(centralView, 4, 20); write16(centralView, 6, 20); write16(centralView, 8, 0x0800); write16(centralView, 10, 0);
    write32(centralView, 16, crc); write32(centralView, 20, data.length); write32(centralView, 24, data.length); write16(centralView, 28, name.length); write32(centralView, 42, offset); directory.set(name, 46);
    central.push(directory);
    offset += header.length + data.length;
  }
  const centralSize = central.reduce((sum, item) => sum + item.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  write32(endView, 0, 0x06054b50); write16(endView, 8, central.length); write16(endView, 10, central.length); write32(endView, 12, centralSize); write32(endView, 16, offset);
  const chunks = [...local, ...central, end];
  const output = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let cursor = 0;
  for (const chunk of chunks) { output.set(chunk, cursor); cursor += chunk.length; }
  return new Blob([output.buffer as ArrayBuffer], { type: "application/zip" });
}

function inlineLocalAssets(files: Record<string, string>) {
  const source = files["index.html"] || files["public/index.html"] || "";
  if (!source) return "";
  const parser = new DOMParser();
  const doc = parser.parseFromString(source, "text/html");
  doc.querySelectorAll("script[src]").forEach(script => {
    const src = script.getAttribute("src")?.replace(/^\.\//, "");
    const match = src ? files[src] ?? files[`src/${src}`] : undefined;
    if (match !== undefined) { script.removeAttribute("src"); script.textContent = match; }
  });
  doc.querySelectorAll('link[rel="stylesheet"][href]').forEach(link => {
    const href = link.getAttribute("href")?.replace(/^\.\//, "");
    const match = href ? files[href] ?? files[`src/${href}`] : undefined;
    if (match !== undefined) { const style = doc.createElement("style"); style.textContent = match; link.replaceWith(style); }
  });
  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}

function withPreviewErrorCapture(html: string) {
  const capture = `<script>(function(){window.onerror=function(m,s,l,c){parent.postMessage({type:'lexed-preview-error',message:String(m)+' at '+l+':'+c},'*')};var e=console.error.bind(console);console.error=function(){parent.postMessage({type:'lexed-preview-error',message:Array.from(arguments).map(String).join(' ')},'*');e.apply(console,arguments)}})()<\/script>`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head([^>]*)>/i, `<head$1>${capture}`) : `${capture}${html}`;
}

export default function LexedCodeWorkspace({ open, request, onClose }: Props) {
  const [tasks, setTasks] = useState<CodeTask[]>([]);
  const [files, setFiles] = useState<Record<string, string>>({});
  const [selectedFile, setSelectedFile] = useState("");
  const [contract, setContract] = useState("");
  const [audit, setAudit] = useState("");
  const [status, setStatus] = useState("Ready to build");
  const [error, setError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [previewMode, setPreviewMode] = useState(false);
  const [running, setRunning] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const doneRequestRef = useRef("");
  const filesList = useMemo(() => Object.keys(files).sort(), [files]);
  const indexHtml = useMemo(() => inlineLocalAssets(files), [files]);
  const frameContent = useMemo(() => indexHtml ? withPreviewErrorCapture(indexHtml) : "", [indexHtml]);
  const selectedContent = selectedFile ? files[selectedFile] ?? "" : "";

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.source !== document.querySelector<HTMLIFrameElement>(".lexed-preview-frame")?.contentWindow || event.data?.type !== "lexed-preview-error") return;
      setPreviewError(String(event.data.message || "Preview error"));
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  const runSwarm = async (prompt: string, glbMetadata?: string, requestId?: string) => {
    setRunning(true); setError(""); setAudit(""); setPreviewError(""); setPreviewMode(false); setTasks([]); setFiles({}); setSelectedFile(""); setStatus("Starting the architecture orchestrator…");
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetch("/api/code/swarm", {
        method: "POST", credentials: "include", headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ prompt, model: request?.model ?? "Nore 5.2", glbMetadata }), signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(body?.message || "Lexed Code could not start the swarm.");
      }
      if (!response.body) throw new Error("Lexed Code returned no event stream.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const handle = (frame: string) => {
        const line = frame.split(/\r?\n/).find(part => part.startsWith("data:"));
        if (!line) return;
        const event = JSON.parse(line.slice(5).trimStart()) as SwarmEvent;
        if (event.type !== "swarm_event") return;
        if (event.event === "status") setStatus(String(event.text || "Working…"));
        if (event.event === "phase") setStatus(String(event.label || "Working…"));
        if (event.event === "task_board") { setTasks(event.tasks ?? []); setContract(String(event.contract ?? "")); }
        if (event.event === "task_claimed" || event.event === "task_completed" || event.event === "task_failed") setTasks(event.tasks ?? []);
        if (event.event === "task_completed" && event.file?.path && typeof event.file?.content === "string") {
          setFiles(current => ({ ...current, [event.file.path]: event.file.content })); setSelectedFile(event.file.path);
        }
        if (event.event === "audit") setAudit(String(event.report || ""));
        if (event.event === "result") {
          setFiles(event.files ?? {}); setTasks(event.tasks ?? []); setAudit(String(event.audit || ""));
          const firstFile = Object.keys(event.files ?? {}).sort()[0]; if (firstFile) setSelectedFile(firstFile);
          setStatus(event.complete ? "Build complete · integration audit finished" : "Build incomplete · inspect failed tasks and retry");
          if (requestId) doneRequestRef.current = requestId;
        }
        if (event.event === "error") throw new Error(String(event.message || "Lexed Code failed."));
      };
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
        const frames = buffer.split(/\r?\n\r?\n/); buffer = frames.pop() ?? "";
        for (const frame of frames) handle(frame);
        if (done) break;
      }
      if (buffer.trim()) handle(buffer);
    } catch (cause) {
      if ((cause as Error)?.name !== "AbortError") setError(cause instanceof Error ? cause.message : "Lexed Code failed.");
    } finally { setRunning(false); }
  };

  useEffect(() => {
    if (!open || !request || doneRequestRef.current === request.id) return;
    doneRequestRef.current = request.id;
    void runSwarm(request.prompt, request.glbMetadata, request.id);
  }, [open, request?.id]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const downloadZip = () => {
    if (!filesList.length) return;
    const url = URL.createObjectURL(zipFiles(files)); const link = document.createElement("a"); link.href = url; link.download = "lexed-code.zip"; link.click(); URL.revokeObjectURL(url);
  };
  const downloadSingleHtml = () => {
    if (!indexHtml) { setError("No index.html was produced to bundle as a standalone page."); return; }
    const url = URL.createObjectURL(new Blob([indexHtml], { type: "text/html" })); const link = document.createElement("a"); link.href = url; link.download = "lexed-code-standalone.html"; link.click(); URL.revokeObjectURL(url);
  };
  const copySelected = async () => {
    if (!selectedContent) return;
    try { await navigator.clipboard.writeText(selectedContent); setCopyStatus("Copied"); window.setTimeout(() => setCopyStatus(""), 1400); }
    catch { setCopyStatus("Clipboard unavailable"); }
  };
  const autoFix = () => {
    const currentFiles = filesList.map(path => `FILE ${path}\n${files[path]}`).join("\n\n");
    const fixPrompt = `Fix the exact Live Sandbox Preview error below in the existing multi-file codebase. Preserve all working behavior and the shared contract. Return a corrected complete codebase split across complete files. Do not return a summary or pseudocode.\n\nOriginal request:\n${request?.prompt ?? ""}\n\nRuntime error:\n${previewError}\n\nCurrent codebase:\n${currentFiles}`;
    void runSwarm(fixPrompt, request?.glbMetadata);
  };

  return <AnimatePresence>{open && <motion.div className="lexed-code-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
    <motion.section className="lexed-code-drawer" initial={{ x: 60, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 60, opacity: 0 }} aria-label="Lexed Code IDE drawer">
      <header className="lexed-code-header"><div className="lexed-code-title"><span className="lexed-code-mark"><FileCode2 size={17} /></span><div><strong>Lexed Code</strong><small>Multi-file architecture · work-stealing swarm</small></div></div><div className="lexed-code-header-actions"><span className={`lexed-code-status ${running ? "working" : ""}`}>{running && <LoaderCircle size={13} className="spin" />}{status}</span><button className="glass-icon small" onClick={() => { abortRef.current?.abort(); onClose(); }} aria-label="Close Lexed Code"><X size={15} /></button></div></header>
      <div className="lexed-code-content">
        <aside className="lexed-code-telemetry"><div className="code-panel-label"><FolderTree size={13} /> SWARM TASK BOARD</div>
          {tasks.length ? tasks.map(task => <div className={`code-task-row ${task.status}`} key={task.id}><span className="code-task-state">{task.status === "done" ? <Check size={12} /> : task.status === "running" ? <LoaderCircle size={12} className="spin" /> : task.status === "failed" ? <AlertTriangle size={12} /> : <i />}</span><span className="code-task-copy"><strong>{task.title}</strong><small>{task.targetFile} · {task.worker || task.engine}</small></span></div>) : <p className="code-empty">The orchestrator will divide this request into 4–8 file tasks.</p>}
          <div className="code-contract"><strong>Shared interface contract</strong><p>{contract || "Exact exports and types will appear after Phase 0."}</p></div>
        </aside>
        <main className="lexed-code-editor">
          <div className="lexed-code-toolbar"><div className="lexed-code-tabs"><span className={previewMode ? "" : "active"} onClick={() => setPreviewMode(false)}>Files</span><span className={previewMode ? "active" : ""} onClick={() => setPreviewMode(true)}><Play size={12} /> Preview</span></div><div className="lexed-code-actions"><button onClick={() => void copySelected()} disabled={!selectedContent}><Clipboard size={13} />{copyStatus || "Copy file"}</button><button onClick={downloadSingleHtml} disabled={!indexHtml}><FileCode2 size={13} />Bundle into Single HTML</button><button onClick={downloadZip} disabled={!filesList.length}><Download size={13} />Download ZIP</button></div></div>
          {error && <div className="lexed-code-error" role="alert"><AlertTriangle size={14} />{error}</div>}
          {previewError && <div className="lexed-preview-error"><AlertTriangle size={14} /><span>{previewError}</span><button onClick={autoFix} disabled={running}><RefreshCw size={12} />Auto-Fix Error</button></div>}
          <div className="lexed-code-workbench">
            <nav className="lexed-file-tree" aria-label="Generated files"><div className="code-panel-label">FILES</div>{filesList.map(path => <button key={path} className={selectedFile === path && !previewMode ? "active" : ""} onClick={() => { setSelectedFile(path); setPreviewMode(false); }}><FileCode2 size={13} />{path}</button>)}</nav>
            <div className="lexed-code-main">{previewMode ? (frameContent ? <iframe className="lexed-preview-frame" title="Lexed Code live sandbox preview" sandbox="allow-scripts" srcDoc={frameContent} onLoad={() => setPreviewError("")} /> : <div className="code-empty">A runnable `index.html` file is required for the isolated preview.</div>) : selectedFile ? <div className="lexed-code-file"><div className="lexed-code-file-bar"><span>{selectedFile}</span><span>{selectedContent.split("\n").length} lines</span></div><pre><code>{selectedContent}</code></pre></div> : <div className="code-empty">Generated files will appear here as workers complete.</div>}</div>
          </div>
          {audit && <details className="lexed-code-audit"><summary>Integration audit report</summary><pre>{audit}</pre></details>}
        </main>
      </div>
    </motion.section>
  </motion.div>}</AnimatePresence>;
}
