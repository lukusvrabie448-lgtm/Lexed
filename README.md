# Lexed

React / Express / tRPC / Drizzle starter, adapted from the Sandbox web-db-user template.

- `pnpm dev`: development server; honors `PORT` (default 3000).
- `pnpm build` / `pnpm start`: build and serve `dist/index.js` and `dist/public/`.
- `pnpm db:migrate`: apply checked-in migrations. `pnpm db:push`: generate and apply new schema changes.
- `pnpm check` / `pnpm test`: types and application tests.

Start with the Webdev skill's default-template guide. Platform login, storage, payments and service contracts live in its shared references; read the relevant capability before extending its helper.

`server/_core/publicConfig.ts` exposes only named public runtime values. Private keys stay server-side. The platform serves managed `/manus-storage/` assets; the application does not register a second proxy.

## External providers, Composio, and MCP

Copy `.env.example` to `.env` for local development, or configure the listed variables in the production secret manager. Set `GEMINI_API_KEY`, `GROQ_API_KEY`, and `COMPOSIO_API_KEY` only as server-side secrets. Gemini serves Nore aliases and Groq serves Jaer aliases when their corresponding keys are configured; the managed Manus LLM remains the fallback. Never commit `.env` or put provider keys in browser code.

Set `LEXED_VAULT_ENCRYPTION_KEY` to a strong random value before saving MCP authorization headers. The Admin Vault encrypts these values with AES-256-GCM before writing them to the database. Run `pnpm db:migrate` to apply `drizzle/0003_mcp-auth-headers.sql` before using the MCP server editor. Add an HTTPS MCP endpoint in the owner console; Streamable HTTP is attempted first and SSE is used as its fallback. Each authenticated user's chat and Deep Research requests discover only that user's enabled Admin Vault servers, retrieve the live tool list, and close MCP client connections when the turn finishes.

The Composio Plugins and Connections views use the server-only Composio project key and scope connected accounts to an internal Lexed user identifier. A user starts an authorization flow from the plugin list; account credentials remain with Composio and are not returned by the app API.

Platform configuration is readable and editable through `webdev.config`. Default settings are initial values, not enforced constraints. The agent may modify the files, commands and configuration or follow the flexible guide for another stack.
