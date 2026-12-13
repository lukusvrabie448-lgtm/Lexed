import {
  Check,
  ChevronDown,
  Code2,
  FileCode2,
  Layers3,
  Link2,
  Loader2,
  ScrollText,
  ShieldCheck,
  Terminal,
  Timer,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import type {
  LexedCodeCommandItem,
  LexedCodeFile,
  LexedCodeTask,
  LexedCodeTestCase,
  McpToolRunItem,
  McpValidationItem,
} from "@shared/lexedCode";
import { formatTaskDuration, summarizeCommandCounts } from "@/lib/topicSummary";

export type LexedCodeSwarmState = {
  projectTitle: string;
  developmentPlan?: string;
  subagentCount?: number;
  scopeLabel?: string;
  estimatedHours?: number;
  phase: 0 | 1 | 2;
  phaseLabel: string;
  phaseDetail?: string;
  groundings: Array<{
    source: "glb" | "github" | "tavily" | "visuals" | "mcp";
    summary: string;
  }>;
  mcpServers?: McpValidationItem[];
  mcpRuns?: McpToolRunItem[];
  commands?: LexedCodeCommandItem[];
  interfaceContract?: string;
  taskBoard: LexedCodeTask[];
  files: LexedCodeFile[];
  tests?: {
    status: "running" | "passed" | "patched" | "failed";
    passed: number;
    failed: number;
    total: number;
    message: string;
    cases: LexedCodeTestCase[];
    patchedFiles: string[];
  };
  complete: boolean;
  durationMs?: number;
  error?: string;
  refunded?: boolean;
};

export function LexedCodeSwarmCard({
  swarm,
  onOpenIde,
}: {
  swarm: LexedCodeSwarmState;
  onOpenIde: () => void;
}) {
  const [commandsOpen, setCommandsOpen] = useState(true);
  const doneCount = swarm.taskBoard.filter(t => t.status === "done").length;
  const runningCount = swarm.taskBoard.filter(t => t.status === "running").length;
  const totalCount = swarm.taskBoard.length;
  const commands = swarm.commands ?? [];
  const cmdSummary = summarizeCommandCounts(commands);
  const planLines = (swarm.developmentPlan || "")
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .slice(0, 6);

  return (
    <section
      className="lexed-swarm-card"
      aria-label="Lexed Code Subagents"
    >
      <div className="lexed-swarm-head">
        <div className="lexed-swarm-title">
          <span className="lexed-swarm-icon">
            <Code2 size={14} />
          </span>
          <div>
            <strong>{swarm.projectTitle || "Lexed Code Swarm"}</strong>
            <small className="tabular-nums">
              {swarm.phaseLabel}
              {swarm.scopeLabel ? ` · ${swarm.scopeLabel}` : ""}
              {swarm.subagentCount ? ` · ${swarm.subagentCount} subagents` : ""}
              {totalCount > 0 ? ` · ${doneCount}/${totalCount} modules` : ""}
              {runningCount > 0 ? ` · ${runningCount} active` : ""}
              {typeof swarm.durationMs === "number" && swarm.durationMs > 0
                ? ` · ${formatTaskDuration(swarm.durationMs)}`
                : ""}
            </small>
          </div>
        </div>
        {swarm.files.length > 0 && (
          <button
            type="button"
            className="lexed-white-cta"
            onClick={onOpenIde}
          >
            <Layers3 size={13} />
            Open IDE Drawer ({swarm.files.length})
          </button>
        )}
      </div>

      {swarm.phaseDetail && (
        <p className="lexed-swarm-detail">{swarm.phaseDetail}</p>
      )}

      {swarm.error && (
        <div className="lexed-swarm-error" role="alert">
          <TriangleAlert size={13} />
          <span>
            {swarm.error}
            {swarm.refunded ? " · 100% of reserved tokens refunded." : ""}
          </span>
        </div>
      )}

      {commands.length > 0 && (
        <div className="lexed-cmd-box" aria-label="Executed Commands Status">
          <button
            type="button"
            className="lexed-cmd-summary"
            onClick={() => setCommandsOpen(v => !v)}
            aria-expanded={commandsOpen}
          >
            <span className="lexed-cmd-summary-left tabular-nums">
              <Terminal size={12} />
              <strong>
                Ran {cmdSummary.ran} command{cmdSummary.ran === 1 ? "" : "s"}
              </strong>
              {cmdSummary.running > 0 && (
                <span className="lexed-cmd-stat running">
                  · {cmdSummary.running} running
                </span>
              )}
              {cmdSummary.errors > 0 && (
                <span className="lexed-cmd-stat error">
                  · {cmdSummary.errors} error command{cmdSummary.errors === 1 ? "" : "s"}
                </span>
              )}
              {cmdSummary.running === 0 && cmdSummary.errors === 0 && (
                <span className="lexed-cmd-stat ok">· 0 errors</span>
              )}
            </span>
            <ChevronDown size={13} className={commandsOpen ? "rotate" : ""} />
          </button>

          {commandsOpen && (
            <div className="lexed-cmd-rows" role="list">
              {commands.map(cmd => (
                <div
                  key={cmd.id}
                  role="listitem"
                  className={`lexed-cmd-row ${cmd.status}`}
                >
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
                    {typeof cmd.durationMs === "number" && (
                      <span>{cmd.durationMs}ms</span>
                    )}
                    <span className={`lexed-cmd-label ${cmd.status}`}>
                      {cmd.status === "error"
                        ? "error"
                        : cmd.status === "running"
                          ? "running"
                          : "passed"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {swarm.mcpServers && swarm.mcpServers.length > 0 && (
        <div className="lexed-mcp-status-box" aria-label="Validated MCP Servers">
          <div className="lexed-plan-heading">
            <Link2 size={12} />
            <span>MCP Connectivity Validation</span>
          </div>
          <div className="lexed-mcp-status-rows">
            {swarm.mcpServers.map(srv => (
              <div key={srv.id} className={`mcp-status-row ${srv.status}`}>
                <strong>{srv.name}</strong>
                <span className="tabular-nums">
                  {srv.status === "connected"
                    ? `Connected · ${srv.transport.toUpperCase()} · ${srv.latencyMs}ms · ${srv.toolCount} tools`
                    : `Error · ${srv.error || "unreachable"}`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {swarm.mcpRuns && swarm.mcpRuns.length > 0 && (
        <div className="lexed-mcp-status-box" aria-label="Executed MCP Tool Calls">
          <div className="lexed-plan-heading">
            <Timer size={12} />
            <span>MCP Tool Executions ({swarm.mcpRuns.length})</span>
          </div>
          <div className="lexed-mcp-status-rows">
            {swarm.mcpRuns.slice(0, 6).map((run, idx) => (
              <div key={`${run.toolName}-${idx}`} className={`mcp-status-row ${run.status === "ok" ? "connected" : "error"}`}>
                <strong>{run.serverName} · {run.toolName}</strong>
                <span>{run.summary}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {planLines.length > 0 && (
        <div className="lexed-plan-box" aria-label="Development Plan">
          <div className="lexed-plan-heading">
            <ScrollText size={12} />
            <span>Development Plan</span>
          </div>
          <ul className="lexed-plan-list">
            {planLines.map((line, idx) => (
              <li key={idx}>{line.replace(/^[-*•]\s*/, "")}</li>
            ))}
          </ul>
        </div>
      )}

      {swarm.groundings.length > 0 && (
        <div className="lexed-grounding-list">
          {swarm.groundings.map((item, idx) => (
            <div className="lexed-grounding-chip" key={`${item.source}-${idx}`}>
              <span className="lexed-grounding-tag">{item.source.toUpperCase()}</span>
              <span>{item.summary}</span>
            </div>
          ))}
        </div>
      )}

      {swarm.taskBoard.length > 0 && (
        <div
          className={`lexed-task-board ${swarm.taskBoard.length > 6 ? "scrollable" : ""}`}
          role="list"
          aria-label="Task Board"
        >
          {swarm.taskBoard.map(task => (
            <div
              key={task.id}
              role="listitem"
              className={`lexed-task-row ${task.status}`}
            >
              <span className="lexed-task-status-icon" aria-hidden="true">
                {task.status === "done" ? (
                  <Check size={12} />
                ) : task.status === "running" ? (
                  <Loader2 size={12} className="spin" />
                ) : task.status === "error" ? (
                  <TriangleAlert size={12} />
                ) : (
                  <FileCode2 size={12} />
                )}
              </span>
              <div className="lexed-task-copy">
                <div className="lexed-task-top">
                  <strong>{task.targetFile}</strong>
                </div>
                <small>{task.title}</small>
              </div>
              <div className="lexed-task-right">
                {task.worker && (
                  <span className="lexed-worker-badge">{task.worker}</span>
                )}
                <span className={`lexed-status-tag ${task.status}`}>
                  {task.status}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {swarm.tests && (
        <div
          className={`lexed-tests-panel ${swarm.tests.status}`}
          aria-label="Automated Tests"
        >
          <div className="lexed-tests-head">
            <ShieldCheck size={13} />
            <strong>
              Tests
              {swarm.tests.total > 0
                ? ` · ${swarm.tests.passed}/${swarm.tests.total} passed`
                : ""}
            </strong>
            <span className={`lexed-tests-badge ${swarm.tests.status}`}>
              {swarm.tests.status === "running"
                ? "Running"
                : swarm.tests.status === "patched"
                  ? "Repaired & Passed"
                  : swarm.tests.status === "failed"
                    ? `${swarm.tests.failed} failed`
                    : "Passed"}
            </span>
          </div>
          <p className="lexed-tests-summary">
            {swarm.tests.message}
            {swarm.tests.patchedFiles.length > 0
              ? ` (repaired: ${swarm.tests.patchedFiles.join(", ")})`
              : ""}
          </p>
          {swarm.tests.cases.length > 0 && (
            <div className="lexed-tests-cases" role="list">
              {swarm.tests.cases.map(tc => (
                <div
                  key={tc.name}
                  role="listitem"
                  className={`lexed-test-case ${tc.status}`}
                >
                  <span className="lexed-test-case-icon" aria-hidden="true">
                    {tc.status === "passed" ? (
                      <Check size={11} />
                    ) : (
                      <TriangleAlert size={11} />
                    )}
                  </span>
                  <span className="lexed-test-case-name">{tc.name}</span>
                  {tc.detail && (
                    <small className="lexed-test-case-detail">{tc.detail}</small>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
