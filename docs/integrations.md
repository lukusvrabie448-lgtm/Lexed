# Integration reference

## Composio REST API

The Plugins and Connections server uses Composio REST API v3.1 at `https://backend.composio.dev/api/v3.1`, authenticating with the project key in the `x-api-key` header. It calls `GET /toolkits` to populate the plugin catalog, `GET /connected_accounts` filtered by the app's internal per-user identifier, `POST /auth_configs` to create a Composio-managed auth configuration, and `POST /connected_accounts/link` to open the hosted authorization flow. Connected-account responses are reduced to safe metadata before they reach the browser; credential state is not returned.

Sources: [Composio API authentication](https://docs.composio.dev/reference/authenticating-to-composio), [list toolkits API](https://docs.composio.dev/reference/api-reference/toolkits/getToolkits), [connected accounts API](https://docs.composio.dev/reference/api-reference/connected-accounts), [create auth configuration API](https://docs.composio.dev/reference/api-reference/auth-configs/postAuthConfigs), [create hosted connection link API](https://docs.composio.dev/reference/api-reference/connected-accounts/postConnectedAccountsLink).

## MCP

Lexed uses `@modelcontextprotocol/sdk` to open configured remote MCP endpoints. It tries Streamable HTTP first for `http` entries, falls back to SSE on failure, and uses the configured SSE transport directly for `sse` entries. Discovered tool input schemas are reduced to supported keywords before being supplied as model function declarations. Stored auth headers are protected with AES-256-GCM using the runtime-only `LEXED_VAULT_ENCRYPTION_KEY`.

Endpoints are checked when saved and again immediately before connection. HTTPS hosts must resolve only to public IP addresses; private, reserved, loopback, link-local, and metadata destinations are rejected. Cleartext HTTP is permitted only for localhost development, and transport redirects are disabled. Provider, Composio, and vault-encryption credentials are server-side environment variables and must never be placed in frontend code or committed files.


## Google Gemini TTS

Live-chat speech uses the existing server-side `GEMINI_API_KEY` through the Gemini Interactions API. The server requests `gemini-3.8-flash-tts`, selects a supported prebuilt voice, asks for WAV audio, and sets `store: false`; the key remains on the server. The browser posts text and a voice name to `/api/speech/synthesize` and receives audio bytes. If Google synthesis is unavailable, the client falls back to browser speech synthesis. Sources: [Gemini API speech generation](https://ai.google.dev/gemini-api/docs/speech-generation) and [Google Cloud Gemini-TTS voice/model reference](https://docs.cloud.google.com/text-to-speech/docs/gemini-tts).


## Google Gemini REST text generation and streaming

Gemini chat requests use the REST `:generateContent` endpoint for non-stream operations and MCP function-call hops, and `:streamGenerateContent?alt=sse` for chat streaming. Both request forms include `generationConfig.maxOutputTokens: 65536`; the stream route forwards text deltas and the final candidate `finishReason`, then enables continuation for `MAX_TOKENS` or an incomplete Markdown/Canvas artifact. Google documents that `streamGenerateContent?alt=sse` uses the same request body as `generateContent` and returns response chunks. The direct REST per-hop output limit is 65,536 tokens; a response cut off at that limit can report `MAX_TOKENS`.

Sources: [Gemini text generation and streaming](https://ai.google.dev/gemini-api/docs/generate-content/text-generation) and [Gemini long decoding](https://ai.google.dev/gemini-api/docs/generate-content/long-decode).


## Tavily Search

Tavily Search is called only from the explicit Deep Research route, never ordinary chat. The server posts to `https://api.tavily.com/search` with a query, search depth and result limit, using the server-only `TAVILY_API_KEY` as Bearer authentication. Max and Extreme Deep Research may issue one follow-up targeted search only when the critic identifies a conflict or unanswered sub-question. Source: [Tavily Search API](https://docs.tavily.com/documentation/api-reference/endpoint/search).

## Groq chat models

Groq shut down `llama-3.1-8b-instant` and `llama-3.3-70b-versatile` for free and developer-tier accounts on August 16, 2026. Lexed defaults its fast Jaer route to `openai/gpt-oss-20b` and its other Groq routes to `openai/gpt-oss-120b`; explicit `GROQ_MODEL_FAST` and `GROQ_MODEL` runtime overrides remain supported. Sources: [Groq model deprecations](https://console.groq.com/docs/deprecations) and [supported Groq models](https://console.groq.com/docs/models).
