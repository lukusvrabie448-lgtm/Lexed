# Lexed implementation plan

## Scope and delivery approach

Lexed will be implemented as a React + TypeScript/Vite client with the initialized Express + tRPC + Drizzle/MySQL server. The first delivered slice will be a polished, functional chat workspace with real Manus OAuth session plumbing preserved from the starter, server-owned role/token policy primitives, a streaming-ready chat boundary, and interactive UI states for the model lineup, thinking modes, tool modes, conversations, canvas, research, uploads, and owner administration. Provider credentials are never embedded in source; future external providers are represented through protected runtime configuration and encrypted-at-rest records on the server.

Required application behavior from the request is preserved: the assistant brand is always Lexed, the greeting is personalized from the authenticated profile, ordinary users have a numeric daily token balance while the owner receives server-validated premium/infinite treatment, all seven named model aliases and five thinking modes are selectable, the plus menu exposes the five requested modes, and the owner dashboard exposes provider/MCP configuration surfaces. Where a third-party provider is not configured, the managed Manus LLM path is the safe default and the UI explains configuration status rather than pretending an external key is active.

## Project structure

- `client/src/pages/Home.tsx`: primary Lexed workspace, conversation rail, chat timeline, prompt composer, tool popover, model/thinking controls, and canvas/admin overlays.
- `client/src/index.css`: dark liquid-glass visual system, responsive layout, mesh background, orb/wave animations, focus and send transitions.
- `client/src/App.tsx`: route registration and app providers.
- `server/routers.ts`: authenticated profile, token snapshot, chat orchestration boundary, and admin configuration procedures.
- `server/db.ts` and `drizzle/schema.ts`: user profile, token ledger/balance, conversations/messages, provider vault metadata, and MCP configuration persistence.
- `server/_core/index.ts`: health endpoint, tRPC middleware, and future streaming HTTP boundary.
- `public/manus-routes.json`: complete non-API page route manifest.
- `app.config.ts`: durable project logo metadata.
- `TODO.md`: outcome-level acceptance clauses and progress state.

## Design system

### Candidate movements

- Liquid Glass / refractive interface — 0.07
- Editorial command center — 0.05
- Quiet cybernetic atelier — 0.03

### Chosen movement: Liquid Glass / refractive interface

**Design Movement:** A nocturnal, refractive glass surface over a slow-moving aurora mesh; the interface feels like an instrument panel that happens to be warm and human.

**Core Principles:** Layered translucency over hard borders; generous negative space around the first prompt; information appears as calm, compact capsules; every state transition has a physical-feeling response.

**Color Philosophy:** Ink navy and near-black violet establish depth. Opal cyan is the signature brand color for intelligence and active controls, while a restrained lilac accent marks synthesis and creative tools. Warm off-white copy keeps the product from becoming cold or overly technical.

**Layout Paradigm:** A slim left conversation rail and a wide asymmetric command surface, with the empty-state greeting floating above a low prompt dock. Secondary workflows open as side sheets or split panes instead of replacing the chat context.

**Signature Elements:** The Lexed prism wordmark; a small liquid neural orb that becomes the thinking indicator; and softly glowing glass capsules for tokens, model identity, and live reasoning steps.

**Interaction Philosophy:** Controls should feel magnetized to the pointer, selected states should refract light rather than turn into solid buttons, and high-impact actions should morph in place so the user always understands what changed.

**Animation:** Use short spring transitions for selection and menu expansion, a slow 18–24 second background mesh drift, a 2–3 second neural orb pulse while thinking, and an 180–240ms send-button morph from arrow to stop state. Respect reduced-motion preferences.

**Typography System:** Use a modern grotesk stack (`Inter`, `ui-sans-serif`, `system-ui`) for navigation and controls; use slightly relaxed line-height and semibold sentence-case headings for warmth and scanability.

**Brand Essence:** A calm multi-engine thinking workspace for people who want AI to cross-check itself without losing the human thread. Personality: lucid, assured, curious.

**Brand Voice:** Headlines are concise and quietly confident. Example lines: “Make the hard part legible.” and “Lexed is ready when you are.”

**Wordmark & Logo:** A custom `L` prism mark formed from two offset translucent wedges, paired with the lowercase `lexed` wordmark in tracked semibold type; the mark is implemented as CSS/SVG rather than default text alone.

**Signature Brand Color:** Opal cyan `#8EE8FF`, used sparingly for active intelligence and the owner-grade infinite counter.

## Backend and security

- Preserve the starter Manus OAuth session cookie contract (`webdev_app_session`, `SameSite=None; Secure`) and use `protectedProcedure`/`adminProcedure` for server authorization.
- Enforce owner access on the server using the authenticated profile email and a server-side owner configuration value. The client must not grant admin, premium, or infinite balance based on local state.
- Store token balance/last reset server-side. Reset ordinary users to 500 once per UTC day, debit by the selected thinking multiplier before generation, and reject insufficient balances. Owner requests do not debit.
- Keep Gemini, Groq, Composio, and the MCP vault encryption key in runtime-only server environment secrets. Gemini and Groq requests are sent only from the server; managed Manus LLM remains the fallback.
- Connect every enabled Admin Vault MCP server with `@modelcontextprotocol/sdk`, try Streamable HTTP before SSE fallback, discover live tools with `listTools()`, inject connected server/tool names into each model system prompt, and execute function calls against their originating MCP clients.
- Sanitize MCP input schemas to the JSON Schema subset accepted by Gemini and use the multi-turn Gemini function-calling loop for chat and each Deep Research generation phase.
- Encrypt saved MCP auth headers with AES-256-GCM, keep server credentials out of browser responses, and limit configuration operations to the owner console.
- Add compact Settings, Plugins, and Connections entries to the existing sidebar; use Composio's server-side API for toolkit discovery, hosted auth links, and user-scoped connected-account status.

## Lexed Code extension

Lexed Code is a scoped code-generation workspace launched from the existing plus menu or by the `/code ` composer prefix; ordinary chat, existing model aliases, OAuth, and unrelated panels remain unchanged. Reuse the current dark Liquid Glass system rather than redesigning the application shell. The sidebar is reordered to Connections, Plugins, Settings, Lexed Code, then Chats, with Lexed Code immediately above the conversation list.

The authenticated `/api/code/swarm` SSE boundary validates requests, uses the existing Google, Groq, and Tavily server-side keys, and returns structured `swarm_event` records. Phase 0 asks Google AI Studio with the Nore 5.2 alias and high thinking for a validated JSON task board (4–8 atomic file tasks) plus an exact shared interface/export contract. Phase 1 runs three async workers with a synchronous, dependency-aware `claimNextTask()` critical section; each worker publishes completion then claims again. Heavy source modules use Google AI Studio with 65,536 output tokens; helper and research tasks may use the existing Groq route and Google fallback. Tavily is available only to code-mode workers and only when the task needs current library/API documentation.

Phase 2 runs the cross-file Integration Auditor and emits real-time task/worker telemetry. The client renders a scoped IDE output drawer with a file tree, per-file copy, ZIP download, single-HTML export, and sandboxed Live Preview. Preview errors are captured and offered to an explicit Auto-Fix action. GitHub repository context is fetched only from explicitly referenced GitHub repositories/files, using a read-only token encrypted server-side and never returned to the browser. `.glb` attachments are parsed client-side from the GLB v2 JSON chunk; node/joint names, animation names, mesh names, and accessor bounds are passed as bounded prompt metadata, not raw binary data.

GitHub credentials remain owner-only in the Admin Vault and server authorization stays independent of client UI state. The code-workspace task board and file outputs are request-scoped in memory/client state; do not add persistent chat records or alter the existing login/session contract. Do not apply schema changes directly to the shared database during validation; if persistence cannot be safely added without a migration, keep the encrypted token in an existing encrypted vault row and add a migration only when necessary.

## Build workflow

Implement in focused batches: schema/server contract, core UI and liquid-glass CSS, then tool panes and admin surfaces. Register TypeScript post-edit diagnostics (already enabled), run `pnpm check`, `pnpm test`, and `pnpm build`, declare the dev command via `webdev.config`, verify `/api/health` and `/manus-routes.json`, then capture a visual preview for the main route. Save the delivered change to the canonical `origin/main` checkpoint before handoff. Do not enable auto-publish or publish without an explicit request.
