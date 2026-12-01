import type { Request, Response } from "express";
import { z } from "zod";
import { consumeTokens } from "./db";
import { sdk } from "./_core/sdk";
import { generateLexedCodePass, type LexedCodeEngine } from "./providers";
import { fetchReferencedGitHubContext, fetchTavilyDocs } from "./code-grounding";

export const maxDuration = 300;

const requestSchema = z.object({
  prompt: z.string().trim().min(1).max(12000),
  model: z.string().max(64).optional(),
  glbMetadata: z.string().max(12000).optional(),
});

const engineSchema = z.enum(["ai_studio", "groq"]);
type TaskStatus = "pending" | "running" | "done" | "failed" | "blocked";
type CodeTask = { id: string; title: string; targetFile: string; engine: LexedCodeEngine; dependsOn: string[]; status: TaskStatus; worker?: string; output?: string; error?: string };
type TaskBoard = { tasks: CodeTask[]; contract: string };

function sendEvent(res: Response, event: Record<string, unknown>, disconnected: () => boolean) {
  if (!disconnected() && !res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify({ type: "swarm_event", ...event })}\n\n`);
}

function parseJsonObject(text: string): any {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first < 0 || last < first) throw new Error("The orchestrator did not return a JSON task board.");
  return JSON.parse(trimmed.slice(first, last + 1));
}

function sanitizeTargetFile(value: unknown) {
  if (typeof value !== "string") return "";
  const normalized = value.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  if (!normalized || normalized.startsWith("/") || normalized.split("/").some(part => !part || part === "." || part === "..") || normalized.length > 180 || !/^[A-Za-z0-9._/-]+$/.test(normalized)) return "";
  return normalized;
}

export function validateCodeTaskBoard(raw: any): TaskBoard {
  const rawTasks = Array.isArray(raw?.tasks) ? raw.tasks : raw?.taskBoard;
  const contract = typeof raw?.contract === "string" ? raw.contract.trim() : typeof raw?.sharedInterfaceContract === "string" ? raw.sharedInterfaceContract.trim() : "";
  if (!Array.isArray(rawTasks) || rawTasks.length < 4 || rawTasks.length > 8 || !contract) throw new Error("The orchestrator must return 4–8 tasks and a shared interface contract.");
  const seen = new Set<string>();
  const tasks = rawTasks.map((item: any, index: number): CodeTask => {
    const id = typeof item?.id === "string" ? item.id.trim() : `task-${index + 1}`;
    const title = typeof item?.title === "string" ? item.title.trim() : "";
    const targetFile = sanitizeTargetFile(item?.targetFile);
    if (!/^[A-Za-z0-9_-]{1,48}$/.test(id) || seen.has(id) || !title || title.length > 180 || !targetFile) throw new Error("The orchestrator returned a task with an invalid ID, title, or targetFile.");
    seen.add(id);
    const engine = engineSchema.parse(item.engine);
    const dependsOn = Array.isArray(item.dependsOn) ? item.dependsOn.filter((dep: unknown): dep is string => typeof dep === "string").slice(0, 8) : [];
    return { id, title, targetFile, engine, dependsOn, status: "pending" };
  });
  const ids = new Set(tasks.map(task => task.id));
  for (const task of tasks) if (task.dependsOn.some(id => !ids.has(id) || id === task.id)) throw new Error(`Task ${task.id} has an invalid dependency.`);
  const resolved = new Set<string>();
  while (resolved.size < tasks.length) {
    const ready = tasks.filter(task => !resolved.has(task.id) && task.dependsOn.every(dep => resolved.has(dep)));
    if (!ready.length) throw new Error("The task board contains a dependency cycle.");
    ready.forEach(task => resolved.add(task.id));
  }
  return { tasks, contract: contract.slice(0, 12000) };
}

function cleanGeneratedFile(text: string) {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```[^\n]*\n([\s\S]*?)\n```\s*$/);
  return (fenced?.[1] ?? trimmed).replace(/\s+$/, "") + "\n";
}

function isDocsTask(task: CodeTask, prompt: string) {
  return /docs?|research|api|library|package|framework|sdk|dependency/i.test(`${task.title} ${prompt}`);
}

export async function streamCodeSwarm(req: Request, res: Response) {
  const user = await sdk.authenticateRequest(req).catch(() => null);
  if (!user) return res.status(401).json({ message: "Sign in to use Lexed Code." });
  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "The Lexed Code request is invalid or too large." });
  const input = parsed.data;
  const ownerEmail = process.env.LEXED_OWNER_EMAIL?.trim().toLowerCase();
  const isOwner = Boolean(ownerEmail && user.email?.toLowerCase() === ownerEmail);
  const debit = await consumeTokens(user.id, 10, isOwner);
  if (!debit) return res.status(403).json({ message: "Lexed Code requires 10 tokens for the high-thinking build pass." });

  res.status(200).set({ "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
  res.flushHeaders?.();
  let disconnected = false;
  const isDisconnected = () => disconnected;
  const onClose = () => { if (!res.writableEnded) disconnected = true; };
  res.on("close", onClose);
  const heartbeat = setInterval(() => sendEvent(res, { event: "status", text: "Lexed Code swarm is still working…" }, isDisconnected), 3000);
  heartbeat.unref?.();

  try {
    sendEvent(res, { event: "phase", phase: 0, status: "active", label: "Orchestrating architecture and shared interfaces" }, isDisconnected);
    const githubContext = await fetchReferencedGitHubContext(input.prompt, user.id, isOwner);
    const glbContext = input.glbMetadata ? `Attached GLB model metadata (parsed in browser):\n${input.glbMetadata}` : "No GLB model metadata attached.";
    const contextBlock = [githubContext ? `Referenced GitHub repository context:\n${githubContext}` : "No GitHub repository context was referenced.", glbContext].join("\n\n");
    const orchestratorText = await generateLexedCodePass({
      ownerUserId: user.id,
      alias: "Nore 5.2",
      maxTokens: 6500,
      thinking: "High",
      engine: "ai_studio",
      messages: [
        { role: "system", content: "You are Lexed Code's architecture orchestrator. Analyze the user's code request and return only valid JSON with exactly two top-level fields: tasks and contract. Return 4–8 atomic tasks. Each task must have id, title, targetFile, engine (ai_studio or groq), dependsOn (array of task IDs), and status exactly pending. Use ai_studio for heavy engine/core modules and groq only for fast helper/research/verification modules. Ensure every task writes one complete file and ensure the dependency graph is acyclic. contract must specify exact exports, class names, signatures, event names, and shared types that all modules must follow. Do not write the files yet." },
        { role: "user", content: `Original code request:\n${input.prompt}\n\n${contextBlock}\n\nCreate the ordered task board and strict shared interface/export contract now.` },
      ],
    });
    const board = validateCodeTaskBoard(parseJsonObject(orchestratorText));
    const taskSnapshot = () => board.tasks.map(({ output: _output, error: _error, ...task }) => task);
    sendEvent(res, { event: "phase", phase: 0, status: "complete", label: "Architecture contract ready" }, isDisconnected);
    sendEvent(res, { event: "task_board", tasks: taskSnapshot(), contract: board.contract, workers: ["Worker 1", "Worker 2", "Worker 3"] }, isDisconnected);

    const buildFiles: Record<string, string> = {};
    let lock = false;
    const claimNextTask = (): CodeTask | null => {
      if (lock) return null;
      lock = true;
      try {
        const task = board.tasks.find(candidate => candidate.status === "pending" && candidate.dependsOn.every(id => board.tasks.find(dep => dep.id === id)?.status === "done"));
        if (!task) return null;
        task.status = "running";
        return task;
      } finally { lock = false; }
    };

    sendEvent(res, { event: "phase", phase: 1, status: "active", label: "Three workers generating modules" }, isDisconnected);
    const workerLoop = async (worker: string) => {
      while (!isDisconnected()) {
        const task = claimNextTask();
        if (!task) {
          if (board.tasks.some(item => item.status === "running")) { await new Promise(resolve => setTimeout(resolve, 80)); continue; }
          break;
        }
        task.worker = worker;
        sendEvent(res, { event: "task_claimed", worker, taskId: task.id, targetFile: task.targetFile, engine: task.engine, tasks: taskSnapshot() }, isDisconnected);
        try {
          const dependencies = task.dependsOn.map(id => board.tasks.find(item => item.id === id)).filter((item): item is CodeTask => Boolean(item));
          const dependencyFiles = dependencies.map(item => `FILE ${item.targetFile}\n${buildFiles[item.targetFile] ?? item.output ?? ""}`).join("\n\n");
          const docsQuery = `${task.title}. ${input.prompt.slice(0, 600)}`; 
          const docs = isDocsTask(task, input.prompt) ? await fetchTavilyDocs(docsQuery) : "";
          const tokenBudget = task.engine === "ai_studio" ? 65536 : 2200;
          const generated = await generateLexedCodePass({
            ownerUserId: user.id,
            alias: task.engine === "groq" ? "Jaer 4.5" : "Nore 5.2",
            maxTokens: tokenBudget,
            thinking: task.engine === "ai_studio" ? "High" : "Low",
            engine: task.engine,
            messages: [
              { role: "system", content: `You are ${worker}, a Lexed Code implementation worker. Write exactly one complete file for targetFile ${task.targetFile}. Follow this strict shared export/interface contract exactly; do not rename types, exports, or events. Return only the complete file content, with no explanation. If you use Markdown fences, use exactly one outer code fence. Heavy modules must remain complete, never summaries or pseudocode.\n\nSHARED CONTRACT:\n${board.contract}` },
              { role: "user", content: `Original request:\n${input.prompt}\n\nTask ${task.id}: ${task.title}\nTarget file: ${task.targetFile}\nRequired engine: ${task.engine}\n\nDependency files already completed:\n${dependencyFiles || "None"}\n\nGrounding context:\n${contextBlock}\n\nLive documentation retrieved for this task:\n${docs || "No live documentation lookup was required or available."}\n\nProduce the full contents of ${task.targetFile}.` },
            ],
          });
          const output = cleanGeneratedFile(generated);
          if (!output.trim()) throw new Error("Worker returned an empty file.");
          task.output = output;
          task.status = "done";
          buildFiles[task.targetFile] = output;
          sendEvent(res, { event: "task_completed", worker, taskId: task.id, targetFile: task.targetFile, engine: task.engine, tasks: taskSnapshot(), file: { path: task.targetFile, content: output } }, isDisconnected);
        } catch (error) {
          task.status = "failed";
          task.error = error instanceof Error ? error.message : "Worker task failed.";
          sendEvent(res, { event: "task_failed", worker, taskId: task.id, targetFile: task.targetFile, message: "This module could not be generated.", tasks: taskSnapshot() }, isDisconnected);
        }
      }
    };
    await Promise.all([workerLoop("Worker 1"), workerLoop("Worker 2"), workerLoop("Worker 3")]);
    for (const task of board.tasks) if (task.status === "pending" && task.dependsOn.some(id => board.tasks.find(dep => dep.id === id)?.status === "failed" || board.tasks.find(dep => dep.id === id)?.status === "blocked")) task.status = "blocked";
    const hasFailures = board.tasks.some(task => task.status === "failed" || task.status === "blocked");
    sendEvent(res, { event: "phase", phase: 1, status: hasFailures ? "incomplete" : "complete", label: hasFailures ? "Some modules need a retry" : "All modules completed" }, isDisconnected);

    let audit = "Integration audit skipped because at least one file task failed.";
    if (!hasFailures && !isDisconnected()) {
      sendEvent(res, { event: "phase", phase: 2, status: "active", label: "Auditing cross-file imports, exports, and types" }, isDisconnected);
      const filesText = Object.entries(buildFiles).map(([path, content]) => `FILE ${path}\n${content}`).join("\n\n");
      const auditPrompt = `Verify every cross-file import, export, signature, and shared type against the contract. Report concrete mismatches only; do not rewrite files.\n\nCONTRACT:\n${board.contract}\n\nFILES:\n${filesText}`;
      const groqAudit = await generateLexedCodePass({ ownerUserId: user.id, alias: "Jaer 4.5", maxTokens: 2200, thinking: "Low", engine: "groq", messages: [{ role: "system", content: "You are the Groq integration auditor. Be exact and concise." }, { role: "user", content: auditPrompt }] }).catch(() => "Groq auditor unavailable.");
      const googleAudit = await generateLexedCodePass({ ownerUserId: user.id, alias: "Nore 5.2", maxTokens: 5000, thinking: "High", engine: "ai_studio", messages: [{ role: "system", content: "You are the final Nore 5.2 integration auditor. Check every cross-file import, export, signature, and shared type. Summarize actionable mismatches only; do not replace modules or return pseudocode." }, { role: "user", content: `${auditPrompt}\n\nGroq audit notes:\n${groqAudit}` }] }).catch(() => "Google integration auditor unavailable.");
      audit = `Groq audit:\n${groqAudit}\n\nNore 5.2 audit:\n${googleAudit}`.slice(0, 18000);
      sendEvent(res, { event: "audit", status: "complete", report: audit }, isDisconnected);
      sendEvent(res, { event: "phase", phase: 2, status: "complete", label: "Integration audit finished" }, isDisconnected);
    }
    sendEvent(res, { event: "result", complete: !hasFailures, files: buildFiles, tasks: taskSnapshot(), contract: board.contract, audit, tokenCost: 10 }, isDisconnected);
  } catch (error) {
    console.error("[Lexed Code] Swarm failed:", error instanceof Error ? error.message : "unknown error");
    sendEvent(res, { event: "error", message: error instanceof Error ? error.message : "The Lexed Code swarm could not finish." }, isDisconnected);
  } finally {
    clearInterval(heartbeat);
    res.off("close", onClose);
    if (!res.writableEnded) res.end();
  }
}
