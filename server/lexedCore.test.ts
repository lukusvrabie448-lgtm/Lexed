import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_FAST_GEMINI_MODEL,
  DEFAULT_GEMINI_MODEL,
  configuredProviders,
  extractGeminiOutputText,
  geminiAgentModel,
  geminiModel,
  geminiThinkingConfig,
  groqModel,
  isCodingIntent,
  providerPassPlan,
} from "./providers";
import { isOwnerEmail } from "./_core/owner";
import {
  buildAppleAuthorizeUrl,
  buildGoogleAuthorizeUrl,
  buildMicrosoftAuthorizeUrl,
  cleanOAuthCredential,
  mapFirebaseSignInProvider,
  parseAppleUserPayload,
  resolveAppBaseUrl,
  sanitizeReturnToPath,
} from "./_core/oauthHelpers";
import { sdk } from "./_core/sdk";
import * as db from "./db";
import {
  claimNextTask,
  cleanApiKey,
  extractGithubRepoRef,
  isMcpOnlyCommand,
  normalizeTaskBoard,
  parsePhase0Plan,
  runLexedCodeTestSuite,
  sanitizeTaskForClient,
} from "./lexed-code";
import {
  attachmentInputSchema,
  formatAttachmentTextContext,
  hasBinaryMediaAttachments,
  toGeminiAttachmentParts,
} from "../shared/attachments";
import { sanitizeOpenAiSchema } from "./mcp";
import { getAgentToolDeclarations } from "./agent-mode";
import {
  formatGlbPromptContext,
  parseGlbManifest,
} from "../client/src/lib/glbInspector";
import {
  buildIdePreviewHtml,
  bundleProjectToSingleHtml,
  createZipArchive,
} from "../client/src/lib/codeBundler";
import {
  buildThinkingExplanation,
  deriveThinkingTopic,
  formatTaskDuration,
  formatThinkingPhaseLabel,
  stripMarkdownForSpeech,
  summarizeCommandCounts,
} from "../client/src/lib/topicSummary";

function buildMinimalGlbBuffer(gltfJson: Record<string, unknown>): ArrayBuffer {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltfJson));
  const padLen = (4 - (jsonBytes.length % 4)) % 4;
  const paddedJsonLen = jsonBytes.length + padLen;
  const totalLen = 12 + 8 + paddedJsonLen;
  const buf = new ArrayBuffer(totalLen);
  const view = new DataView(buf);
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, paddedJsonLen, true);
  view.setUint32(16, 0x4e4f534a, true); // "JSON"
  const out = new Uint8Array(buf);
  out.set(jsonBytes, 20);
  for (let i = 0; i < padLen; i += 1) out[20 + jsonBytes.length + i] = 0x20;
  return buf;
}

test("Gemini model routing uses valid free-tier models and normalizes legacy/paid names", () => {
  const empty = {} as NodeJS.ProcessEnv;
  assert.equal(geminiModel("Nore 5.2", empty), DEFAULT_GEMINI_MODEL);
  assert.equal(geminiModel("Soka 5.5", empty), DEFAULT_GEMINI_MODEL);
  assert.equal(geminiModel("Jaer 4.8", empty), DEFAULT_GEMINI_MODEL);
  assert.equal(geminiModel("Maer 3.6", empty), DEFAULT_FAST_GEMINI_MODEL);
  assert.equal(geminiAgentModel(empty), DEFAULT_FAST_GEMINI_MODEL);

  // Guard against plain model mistakes (invalid 3.8-flash, paid-only 4-neon/carbon/argon, deprecated 1.5/2.0/2.5)
  assert.equal(
    geminiModel("Nore 5.2", { GEMINI_MODEL_PRO: "gemini-4-neon" } as NodeJS.ProcessEnv),
    DEFAULT_GEMINI_MODEL
  );
  assert.equal(
    geminiModel("Jaer 4.5", { GEMINI_MODEL_FAST: "gemini-3.8-flash" } as NodeJS.ProcessEnv),
    DEFAULT_FAST_GEMINI_MODEL
  );
  assert.equal(
    geminiAgentModel({ GEMINI_AGENT_MODEL: "gemini-2.5-flash" } as NodeJS.ProcessEnv),
    DEFAULT_FAST_GEMINI_MODEL
  );
  assert.equal(
    geminiAgentModel({ GEMINI_AGENT_MODEL: "gemini-3.1-flash-lite" } as NodeJS.ProcessEnv),
    "gemini-3.1-flash-lite"
  );
});

test("Groq model routing and provider pass planning obey tier & failover rules", () => {
  assert.equal(groqModel("Jaer 4.5", {} as NodeJS.ProcessEnv), "openai/gpt-oss-20b");
  assert.equal(groqModel("Jaer 4.8", {} as NodeJS.ProcessEnv), "openai/gpt-oss-120b");

  const both = {
    GEMINI_API_KEY: "test-gemini",
    GROQ_API_KEY: "test-groq",
  } as NodeJS.ProcessEnv;
  assert.deepEqual(configuredProviders(both), ["google", "groq"]);
  assert.deepEqual(providerPassPlan("Jaer 4.5", "Low", both), ["groq"]);
  assert.deepEqual(providerPassPlan("Jaer 4.8", "Low", both), ["google"]);
  assert.deepEqual(providerPassPlan("Soka 5.5", "Medium", both), ["google", "groq"]);
  assert.deepEqual(providerPassPlan("Nore 5.2", "High", both), ["google", "groq", "google"]);

  const groqOnly = { GROQ_API_KEY: "test-groq" } as NodeJS.ProcessEnv;
  assert.deepEqual(providerPassPlan("Nore 5.2", "Medium", groqOnly), ["groq", "groq"]);
  assert.deepEqual(providerPassPlan("Nore 5.2", "Low", {} as NodeJS.ProcessEnv), []);
});

test("Owner email check normalizes case and whitespace", () => {
  assert.equal(isOwnerEmail("  LUKUSVRABIE356@GMAIL.COM "), true);
  assert.equal(isOwnerEmail("someone@example.com"), false);
  assert.equal(isOwnerEmail(null), false);
});

test("Session JWT signing and verification roundtrips cleanly", async () => {
  const token = await sdk.createSessionToken("firebase-uid-123", {
    name: "Lukus",
    expiresInMs: 60_000,
  });
  const verified = await sdk.verifySession(token);
  assert.ok(verified);
  assert.equal(verified.openId, "firebase-uid-123");
  assert.equal(verified.name, "Lukus");
  assert.equal(await sdk.verifySession(`${token}tampered`), null);
});

test("Local JSON fallback store persists user, 500 daily tokens, 100% refund, and memories", async () => {
  const uid = `test-user-${Date.now()}`;
  await db.upsertUser({
    openId: uid,
    name: "Test Member",
    email: "member@example.com",
    loginMethod: "google",
    role: "user",
  });
  const user = await db.getUserByOpenId(uid);
  assert.ok(user);
  assert.equal(user.email, "member@example.com");

  const initialTokens = await db.getTokenSnapshot(user.id, false);
  assert.equal(initialTokens.balance, 500);

  const afterDebit = await db.consumeTokens(user.id, 10, false);
  assert.equal(afterDebit.balance, 490);

  const afterRefund = await db.refundTokens(user.id, 10, false);
  assert.equal(afterRefund.balance, 500);

  const saved = await db.saveUserMemory(user.id, "Prefer concise architectural notes");
  assert.ok(saved.id > 0);
  const listed = await db.listUserMemories(user.id);
  assert.equal(listed.some(item => item.content === "Prefer concise architectural notes"), true);
  await db.deleteUserMemory(user.id, saved.id);

  // Clean up test record from .lexed-data/store.json if created
  const storePath = path.resolve(process.cwd(), ".lexed-data", "store.json");
  if (fs.existsSync(storePath)) {
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
      users?: Array<{ id: number; openId: string }>;
      tokenBalances?: Array<{ userId: number }>;
      memories?: Array<{ userId: number }>;
    };
    raw.users = (raw.users ?? []).filter(u => u.openId !== uid);
    raw.tokenBalances = (raw.tokenBalances ?? []).filter(t => t.userId !== user.id);
    raw.memories = (raw.memories ?? []).filter(m => m.userId !== user.id);
    fs.writeFileSync(storePath, JSON.stringify(raw, null, 2), "utf8");
  }
});

test("Client-side .glb binary inspector extracts bones, animations, meshes, and bounding box", () => {
  const buffer = buildMinimalGlbBuffer({
    asset: { version: "2.0", generator: "Lexed-3D-Rig" },
    nodes: [{ name: "RootBone" }, { name: "Spine" }, { name: "BodyMesh" }],
    skins: [{ name: "CharacterSkin", joints: [0, 1] }],
    meshes: [
      {
        name: "HeroMesh",
        primitives: [{ attributes: { POSITION: 0 } }],
      },
    ],
    accessors: [{ min: [-1, 0, -0.5], max: [1, 2, 0.5], type: "VEC3" }],
    animations: [{ name: "Idle" }, { name: "RunCycle" }],
  });

  const manifest = parseGlbManifest(buffer, "hero.glb");
  assert.equal(manifest.gltfVersion, 2);
  assert.deepEqual(manifest.meshes, ["HeroMesh"]);
  assert.deepEqual(manifest.bones, ["RootBone", "Spine"]);
  assert.deepEqual(manifest.animations, ["Idle", "RunCycle"]);
  assert.deepEqual(manifest.boundingBox, {
    min: [-1, 0, -0.5],
    max: [1, 2, 0.5],
    size: [2, 2, 1],
  });

  const promptCtx = formatGlbPromptContext(manifest);
  assert.match(promptCtx, /Bones\/Joints \(2\): RootBone, Spine/);
  assert.match(promptCtx, /Animation Clips \(2\): Idle, RunCycle/);
});

test("Lexed Code single-HTML bundler and ZIP archive builder output valid artifacts", () => {
  const files = [
    {
      path: "index.html",
      language: "html",
      content:
        '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><div id="app"></div><script type="module" src="main.js"></script></body></html>',
    },
    {
      path: "styles.css",
      language: "css",
      content: "body { background: #000; color: #fff; }",
    },
    {
      path: "main.js",
      language: "javascript",
      content: 'import { init } from "./state.js"; export const boot = () => init(); boot();',
    },
    {
      path: "state.js",
      language: "javascript",
      content: "export function init() { document.getElementById('app').textContent = 'Ready'; }",
    },
  ];

  const bundled = bundleProjectToSingleHtml(files);
  assert.match(bundled, /<style data-source="styles\.css">/);
  assert.match(bundled, /__lexedDefine\("state\.js"/);
  assert.match(bundled, /__lexedDefine\("main\.js"/);
  assert.doesNotMatch(bundled, /\bimport\s+\{\s*init\s*\}/);
  assert.doesNotMatch(bundled, /\bexport\s+const\s+boot\b/);

  const scriptBody = bundled.match(/<script data-lexed-bundle="esm">([\s\S]*?)<\/script>/)?.[1] ?? "";
  assert.ok(scriptBody.length > 50);
  // Compiles cleanly in standard non-module script context
  assert.doesNotThrow(() => new Function(scriptBody));

  const zip = createZipArchive(files);
  // Local file header signature PK\x03\x04
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
  assert.equal(zip[2], 0x03);
  assert.equal(zip[3], 0x04);
  // End of central directory signature PK\x05\x06 at tail
  const tail = zip.length - 22;
  assert.equal(zip[tail], 0x50);
  assert.equal(zip[tail + 1], 0x4b);
  assert.equal(zip[tail + 2], 0x05);
  assert.equal(zip[tail + 3], 0x06);
});

test("Lexed Code Phase 0 plan normalization, work-stealing claimNextTask, and GitHub repo parser", () => {
  assert.deepEqual(extractGithubRepoRef("Refactor https://github.com/vercel/next.js.git"), {
    owner: "vercel",
    repo: "next.js",
  });
  assert.deepEqual(extractGithubRepoRef("repo: lukus/lexed-app"), {
    owner: "lukus",
    repo: "lexed-app",
  });

  const plan = parsePhase0Plan(
    JSON.stringify({
      projectTitle: "Obsidian Grid",
      interfaceContract: "export function createApp()",
      taskBoard: [
        { id: "t1", title: "HTML shell", targetFile: "/index.html", engine: "flash_lite", dependsOn: [] },
        { id: "t2", title: "Core state", targetFile: "state.js", engine: "hydrogen", dependsOn: ["t99"] },
        { id: "t3", title: "Main entry", targetFile: "main.js", engine: "groq", dependsOn: ["t2"] },
      ],
    })
  );

  assert.equal(plan.projectTitle, "Obsidian Grid");
  assert.equal(plan.tasks.length, 3);
  assert.deepEqual(plan.tasks[1].dependsOn, []); // unknown dep filtered

  const t1 = claimNextTask(plan.tasks, "Worker 1");
  const t2 = claimNextTask(plan.tasks, "Worker 2");
  const blocked = claimNextTask(plan.tasks, "Worker 3");
  assert.equal(t1?.id, "t1");
  assert.equal(t2?.id, "t2");
  assert.equal(blocked, null); // t3 blocked on t2

  t2!.status = "done";
  const t3 = claimNextTask(plan.tasks, "Worker 3");
  assert.equal(t3?.id, "t3");
  assert.equal(t3?.worker, "Worker 3");

  const deduped = normalizeTaskBoard([
    { id: "a", targetFile: "app.js" },
    { id: "a", targetFile: "app.js" },
    { id: "b", targetFile: "ui.js", dependsOn: ["a"] },
  ]);
  assert.equal(deduped.length, 2);
});

test("OAuth helpers map Firebase providers and build Microsoft & Apple authorization URLs", () => {
  assert.equal(mapFirebaseSignInProvider("google.com"), "google");
  assert.equal(mapFirebaseSignInProvider("microsoft.com"), "microsoft");
  assert.equal(mapFirebaseSignInProvider("apple.com"), "apple");
  assert.equal(mapFirebaseSignInProvider(undefined), "firebase");

  assert.equal(
    resolveAppBaseUrl("https://ais-dev-example.run.app/", "http", "localhost:3000"),
    "https://ais-dev-example.run.app"
  );
  assert.equal(
    resolveAppBaseUrl("MY_APP_URL", "https", "ais-pre-example.run.app"),
    "https://ais-pre-example.run.app"
  );

  const msUrl = new URL(
    buildMicrosoftAuthorizeUrl({
      clientId: "ms-client-id",
      redirectUri: "https://app.example.com/api/auth/microsoft/callback",
      state: "signed-state-1",
    })
  );
  assert.equal(msUrl.hostname, "login.microsoftonline.com");
  assert.equal(msUrl.pathname, "/common/oauth2/v2.0/authorize");
  assert.equal(msUrl.searchParams.get("client_id"), "ms-client-id");
  assert.equal(
    msUrl.searchParams.get("redirect_uri"),
    "https://app.example.com/api/auth/microsoft/callback"
  );
  assert.equal(msUrl.searchParams.get("state"), "signed-state-1");

  const appleUrl = new URL(
    buildAppleAuthorizeUrl({
      clientId: "com.lexed.web",
      redirectUri: "https://app.example.com/api/auth/apple/callback",
      state: "signed-state-2",
      nonce: "nonce-123",
    })
  );
  assert.equal(appleUrl.hostname, "appleid.apple.com");
  assert.equal(appleUrl.searchParams.get("client_id"), "com.lexed.web");
  assert.equal(appleUrl.searchParams.get("response_mode"), "form_post");
  assert.equal(appleUrl.searchParams.get("nonce"), "nonce-123");

  assert.deepEqual(
    parseAppleUserPayload(
      JSON.stringify({
        name: { firstName: "Lukus", lastName: "Vrabie" },
        email: "lukus@example.com",
      })
    ),
    { name: "Lukus Vrabie", email: "lukus@example.com" }
  );
  assert.deepEqual(parseAppleUserPayload("invalid-json"), {
    name: null,
    email: null,
  });

  const googleUrl = new URL(
    buildGoogleAuthorizeUrl({
      clientId: "google-client-123.apps.googleusercontent.com",
      redirectUri: "https://app.example.com/api/auth/google/callback",
      state: "google-state-1",
      nonce: "google-nonce-1",
    })
  );
  assert.equal(googleUrl.hostname, "accounts.google.com");
  assert.equal(googleUrl.pathname, "/o/oauth2/v2/auth");
  assert.equal(
    googleUrl.searchParams.get("client_id"),
    "google-client-123.apps.googleusercontent.com"
  );
  assert.equal(
    googleUrl.searchParams.get("redirect_uri"),
    "https://app.example.com/api/auth/google/callback"
  );
  assert.equal(googleUrl.searchParams.get("response_type"), "code");
  assert.equal(googleUrl.searchParams.get("scope"), "openid email profile");
  assert.equal(googleUrl.searchParams.get("state"), "google-state-1");
  assert.equal(googleUrl.searchParams.get("nonce"), "google-nonce-1");
  assert.equal(googleUrl.searchParams.get("prompt"), "select_account");

  assert.equal(sanitizeReturnToPath("/"), "/");
  assert.equal(sanitizeReturnToPath("/login?foo=1"), "/login?foo=1");
  assert.equal(sanitizeReturnToPath("https://evil.com"), "/");
  assert.equal(sanitizeReturnToPath("//evil.com"), "/");
  assert.equal(sanitizeReturnToPath("/\\evil.com"), "/");

  assert.equal(
    cleanOAuthCredential('  "GOCSPX-\n\nabcdef123456"  '),
    "GOCSPX-abcdef123456"
  );
  assert.equal(
    cleanOAuthCredential("GOCSPX- abc\t123\r\nxyz "),
    "GOCSPX-abc123xyz"
  );
  assert.equal(cleanOAuthCredential(undefined), "");
});

test("Unauthenticated requests resolve cleanly to the non-admin guest workspace actor", async () => {
  const actor = await sdk.resolveActor({ headers: {} } as any);
  assert.match(actor.openId, /^guest:anon_[a-f0-9]+$/);
  assert.equal(actor.role, "user");
  assert.equal(actor.email, null);
  assert.ok(actor.id > 0);
});

test("Lexed Code strips quotes/whitespace from keys and masks subagent engine names from client payloads", () => {
  assert.equal(cleanApiKey('  "gsk_abc\n123" '), "gsk_abc123");
  assert.equal(cleanApiKey(undefined), "");

  const sanitized = sanitizeTaskForClient({
    id: "t1",
    title: "Build canvas engine",
    targetFile: "engine.js",
    engine: "hydrogen",
    dependsOn: [],
    status: "done",
    worker: "Subagent 1",
    summary: "Completed by Subagent 1",
  });
  assert.equal("engine" in sanitized, false);
  assert.equal(sanitized.worker, "Subagent 1");

  const vmTools = getAgentToolDeclarations(true).map(t => t.name);
  assert.equal(vmTools.includes("canvas_update"), true);
  assert.equal(vmTools.includes("canvas_playtest"), true);
});

test("Lexed Code scoped bundler handles multi-line ESM imports, module scope isolation, and static audit", async () => {
  const { auditProjectModules } = await import("./lexed-code");

  const multiFiles = [
    {
      path: "index.html",
      language: "html",
      content:
        '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><canvas id="game"></canvas><script type="module" src="main.js"></script></body></html>',
    },
    {
      path: "styles.css",
      language: "css",
      content: "body { margin: 0; background: #050505; }",
    },
    {
      path: "engine.js",
      language: "javascript",
      content: [
        "const GRAVITY = 2400;",
        "export class Player {",
        "  jump() { return GRAVITY; }",
        "}",
        "export default function createEngine() { return new Player(); }",
      ].join("\n"),
    },
    {
      path: "main.js",
      language: "javascript",
      content: [
        "import createEngine, {",
        "  Player,",
        "} from './engine.js';",
        "const GRAVITY = 1200;",
        "const p = createEngine();",
        "console.log(p instanceof Player, GRAVITY);",
      ].join("\n"),
    },
  ];

  assert.deepEqual(auditProjectModules(multiFiles), []);

  const bundled = bundleProjectToSingleHtml(multiFiles);
  assert.match(bundled, /__lexedDefine/);
  assert.match(bundled, /__lexedRequire/);
  assert.doesNotMatch(bundled, /from\s+['"]\.\/engine\.js['"]/);

  const brokenFiles = [
    ...multiFiles.slice(0, 3),
    {
      path: "main.js",
      language: "javascript",
      content: "import { MissingSymbol } from './engine.js';",
    },
  ];
  const brokenAudit = auditProjectModules(brokenFiles);
  assert.equal(brokenAudit.some(msg => msg.includes("MissingSymbol")), true);

  const playtestDecl = getAgentToolDeclarations(true).find(t => t.name === "canvas_playtest");
  const keysSchema = ((playtestDecl?.parameters as any)?.properties?.steps?.items?.properties?.keys?.items) ?? {};
  assert.equal("enum" in keysSchema, false);
});

test("Coding enhancements filter thought parts, map ThinkingLevel, audit JS syntax/TS leaks/HTML refs, and inject IDE console bridge", async () => {
  const { auditProjectModules } = await import("./lexed-code");

  assert.equal(
    extractGeminiOutputText([
      { thought: true, text: "Internal chain of thought" },
      { text: "const answer = 42;" },
    ]),
    "const answer = 42;"
  );

  assert.deepEqual(geminiThinkingConfig("gemini-4-hydrogen", "Extreme"), { thinkingLevel: "XHIGH" });
  assert.deepEqual(geminiThinkingConfig("gemini-4-hydrogen", "Low"), { thinkingLevel: "LOW" });
  assert.equal(geminiThinkingConfig("gemini-3.1-flash-lite", "High"), undefined);

  assert.equal(isCodingIntent("Explain photosynthesis", "Maer 3.6"), false);
  assert.equal(isCodingIntent("Refactor this TypeScript hook", "Maer 3.6"), true);
  assert.equal(isCodingIntent("Hello", "Jaer 4.8"), true);

  const singleTaskPlan = parsePhase0Plan(
    JSON.stringify({
      projectTitle: "Iterative Patch",
      interfaceContract: "export function boostSpeed()",
      taskBoard: [
        { id: "t1", title: "Patch player jump", targetFile: "player.js", engine: "hydrogen", dependsOn: [] },
      ],
    }),
    1
  );
  assert.equal(singleTaskPlan.tasks.length, 1);

  const tsLeakAudit = auditProjectModules([
    { path: "index.html", language: "html", content: '<html><body><script type="module" src="main.js"></script></body></html>' },
    { path: "main.js", language: "javascript", content: "const score: number = 0;\nexport const getScore = () => score;" },
  ]);
  assert.equal(tsLeakAudit.some(msg => msg.includes("TypeScript")), true);

  const jsSyntaxAudit = auditProjectModules([
    { path: "index.html", language: "html", content: '<html><body><script type="module" src="main.js"></script></body></html>' },
    { path: "main.js", language: "javascript", content: "const broken = ;\n" },
  ]);
  assert.equal(jsSyntaxAudit.some(msg => msg.includes("syntax error")), true);

  const missingHtmlAssetAudit = auditProjectModules([
    { path: "index.html", language: "html", content: '<html><head><link rel="stylesheet" href="missing.css"></head><body><script type="module" src="main.js"></script></body></html>' },
    { path: "main.js", language: "javascript", content: "export const ok = true;" },
  ]);
  assert.equal(missingHtmlAssetAudit.some(msg => msg.includes("missing.css")), true);

  const preview = buildIdePreviewHtml([
    { path: "index.html", language: "html", content: '<!doctype html><html><head></head><body><script type="module" src="main.js"></script></body></html>' },
    { path: "main.js", language: "javascript", content: 'console.log("ready");' },
  ]);
  assert.match(preview, /type:\s*"console"/);
  assert.match(preview, /lexed-code-preview-v1/);
});

test("Context-first planning removes Geometry Dash bias, scales 10-30 subagents, and coerces Agent VM tool args", async () => {
  const {
    buildOrchestratorSystemPrompt,
    getSubagentPoolSize,
    normalizeTaskBoard,
    parsePhase0Plan,
  } = await import("./lexed-code");
  const { coerceCanvasToolArgs } = await import("./agent-mode");

  const sysPrompt = buildOrchestratorSystemPrompt(false);
  assert.equal(/geometry\s*dash/i.test(sysPrompt), false);
  assert.match(sysPrompt, /CONTEXT-FIRST PLANNING/i);
  assert.match(sysPrompt, /developmentPlan/);

  assert.equal(getSubagentPoolSize("Low"), 10);
  assert.equal(getSubagentPoolSize("Medium"), 15);
  assert.equal(getSubagentPoolSize("High"), 20);
  assert.equal(getSubagentPoolSize("Max"), 25);
  assert.equal(getSubagentPoolSize("Extreme"), 30);

  const manyTasks = Array.from({ length: 28 }, (_, i) => ({
    id: `m${i + 1}`,
    title: `Module ${i + 1}`,
    targetFile: `src/mod-${i + 1}.js`,
    engine: "flash_lite" as const,
    dependsOn: [],
  }));
  const normalized = normalizeTaskBoard(manyTasks);
  assert.equal(normalized.length, 28);

  const plan = parsePhase0Plan(
    JSON.stringify({
      projectTitle: "Analytics Expense Tracker",
      developmentPlan: [
        "- Understand user request for a monthly expense analytics dashboard",
        "- Build modular state, chart canvas, and CSV export components",
      ],
      interfaceContract: "export function addExpense(item)",
      taskBoard: normalized.slice(0, 12),
    })
  );
  assert.equal(plan.projectTitle, "Analytics Expense Tracker");
  assert.match(plan.developmentPlan, /expense analytics/i);
  assert.equal(plan.tasks.length, 12);

  const fallbackPlan = parsePhase0Plan(
    JSON.stringify({
      projectTitle: "FocusFlow Timer",
      developmentPlan: "4-6 concise bullets describing (a) interpreted user goal & context, (b) visual layout & interaction design",
      interfaceContract: "export function startTimer()",
      taskBoard: normalized.slice(0, 4),
    })
  );
  assert.equal(/4-6 concise bullets describing/i.test(fallbackPlan.developmentPlan), false);
  assert.match(fallbackPlan.developmentPlan, /FocusFlow Timer/);

  const fencedUpdate = coerceCanvasToolArgs("canvas_update", {
    html: "```html\n<!doctype html><html><body><h1>Hello VM World!</h1><p>Running live</p></body></html>\n```",
  }) as { html: string };
  assert.equal(fencedUpdate.html.startsWith("<!doctype html>"), true);
  assert.equal(fencedUpdate.html.includes("```"), false);

  const playtest = coerceCanvasToolArgs("canvas_playtest", {
    goal: "",
    steps: { keys: "Shift + ArrowUp", duration_ms: 99999, click: { x: 1.5, y: -0.2 } },
  }) as { goal: string; steps: Array<{ keys: string[]; duration_ms: number; click?: { x: number; y: number } }> };
  assert.ok(playtest.goal.length > 0);
  assert.equal(playtest.steps.length, 1);
  assert.deepEqual(playtest.steps[0].keys, ["Shift", "ArrowUp"]);
  assert.equal(playtest.steps[0].duration_ms, 4000);
  assert.deepEqual(playtest.steps[0].click, { x: 1, y: 0 });
});

test("Google resilience detects daily quota exhaustion and prioritizes non-cooled fallback models", async () => {
  const {
    isGoogleDailyQuotaExhausted,
    isGoogleModelOnCooldown,
    markGoogleModelCooldown,
    orderGoogleCandidateModels,
  } = await import("./google-resilience");

  assert.equal(
    isGoogleDailyQuotaExhausted(429, "GenerateContentRequestsPerDay exceeded, limit: 20"),
    true
  );
  assert.equal(isGoogleDailyQuotaExhausted(503, "Temporary spike"), false);

  markGoogleModelCooldown("test-exhausted-model", 30_000);
  assert.equal(isGoogleModelOnCooldown("test-exhausted-model"), true);
  assert.deepEqual(
    orderGoogleCandidateModels(["test-exhausted-model", "gemini-3-flash-preview", "test-exhausted-model"]),
    ["gemini-3-flash-preview"]
  );
});

test("Lexed Code scales effort across 5h/48h/126h tiers, cycles keys with cooldown, and compacts old agent turns", async () => {
  const { assessProjectScope, createCyclicKeyPool } = await import("./lexed-code");
  const { compactHistoricalAgentContents } = await import("./agent-mode");

  const smallSprint = assessProjectScope("Build a minimal Pomodoro counter", "Medium", 0);
  assert.equal(smallSprint.estimatedHours, 5);
  assert.equal(smallSprint.tier, "5h Focused Sprint");

  const systemTier = assessProjectScope("Create an interactive habit tracker dashboard", "Extreme", 0);
  assert.equal(systemTier.estimatedHours, 48);
  assert.equal(systemTier.tier, "48h Multi-Module System");

  const flagshipTier = assessProjectScope(
    "Build a complete full-stack Three.js 3D architectural studio engine with level editor",
    "Extreme",
    0
  );
  assert.equal(flagshipTier.estimatedHours, 126);
  assert.equal(flagshipTier.tier, "126h Flagship Architecture");
  assert.equal(flagshipTier.workerDeepeningPasses, 1);

  const pool = createCyclicKeyPool(() => ["k1", "k2", "k3"]);
  assert.deepEqual(pool.orderedKeys(), ["k1", "k2", "k3"]);
  assert.deepEqual(pool.orderedKeys(), ["k2", "k3", "k1"]);
  pool.markCooldown("k3", 20_000);
  const rotatedWithCooldown = pool.orderedKeys();
  assert.equal(rotatedWithCooldown[rotatedWithCooldown.length - 1], "k3");
  pool.markInvalid("k2");
  assert.equal(pool.size(), 2);

  const rawLong = "A".repeat(1500);
  const contents = [
    { role: "user", parts: [{ text: "Start task" }] },
    {
      role: "user",
      parts: [
        {
          functionResponse: {
            name: "web_search",
            response: {
              result: {
                results: Array.from({ length: 8 }, (_, idx) => ({
                  url: `https://example.com/${idx}`,
                  raw_content: rawLong,
                  content: rawLong,
                })),
              },
            },
          },
        },
      ],
    },
    { role: "model", parts: [{ text: "Step 2" }] },
    { role: "user", parts: [{ text: "Step 3" }] },
    { role: "model", parts: [{ text: "Step 4" }] },
    { role: "user", parts: [{ text: "Step 5" }] },
  ];
  const compacted = compactHistoricalAgentContents(contents, 4, 200);
  const oldRes = (compacted[1].parts[0] as any).functionResponse.response.result.results;
  assert.equal(oldRes.length, 4);
  assert.match(oldRes[0].raw_content, /\[compacted\]$/);
  assert.ok(oldRes[0].raw_content.length < 230);
});

test("Creative deliverable planner classifies slideshows/reports/web vs games, enforces anti-game rules, and embeds visual assets", async () => {
  const {
    buildDomainArchitectureGuidance,
    classifyDeliverableDomain,
    shouldGenerateVisualAssets,
  } = await import("./creative-brief");
  const { saveVisualAssetBuffer, serveVisualAsset } = await import("./visual-assets");

  assert.equal(
    classifyDeliverableDomain("Build me a slideshow on renewable energy with interactive animations"),
    "presentation_deck"
  );
  assert.equal(
    classifyDeliverableDomain("Create a pitch deck for an AI coding game startup"),
    "presentation_deck"
  );
  assert.equal(
    classifyDeliverableDomain("Write an executive proposal report for Q3 enterprise cloud migration"),
    "document_report"
  );
  assert.equal(
    classifyDeliverableDomain("Design a clean marketing landing page for an architecture studio"),
    "editorial_web"
  );
  assert.equal(
    classifyDeliverableDomain("Build a revenue KPI analytics dashboard"),
    "data_dashboard"
  );
  assert.equal(
    classifyDeliverableDomain("Build a Geometry Dash neon obstacle platformer game"),
    "game_simulation"
  );

  assert.equal(shouldGenerateVisualAssets("presentation_deck", "Build a slideshow"), true);
  assert.equal(shouldGenerateVisualAssets("editorial_web", "Design a studio portfolio"), true);
  assert.equal(shouldGenerateVisualAssets("document_report", "Create an annual report"), true);
  assert.equal(shouldGenerateVisualAssets("game_simulation", "Build a space shooter game"), false);

  const samplePngBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64"
  );
  const saved = await saveVisualAssetBuffer({
    buffer: samplePngBytes,
    mimeType: "image/png",
    provider: "Unit Test",
    caption: "Solar microgrid architecture hero",
    prompt: "Editorial architectural photography of solar microgrid",
    fileName: "assets/visual-1.png",
  });

  const deckGuidanceLocal = buildDomainArchitectureGuidance("presentation_deck", [saved], "local_file");
  assert.match(deckGuidanceLocal, /DO NOT emit an HTML5 <canvas> game loop/i);
  assert.match(deckGuidanceLocal, /\.\/assets\/visual-1\.png/);

  const deckGuidanceUrl = buildDomainArchitectureGuidance("presentation_deck", [saved], "url");
  assert.match(deckGuidanceUrl, new RegExp(saved.urlPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  // Verify serveVisualAsset serves cached PNG with CORS + Content-Type headers
  let statusCode = 0;
  const headers: Record<string, string> = {};
  let sentBody: Buffer | undefined;
  await serveVisualAsset(
    { params: { id: saved.id } } as any,
    {
      setHeader: (k: string, v: string) => { headers[k] = v; },
      status: (code: number) => {
        statusCode = code;
        return {
          send: (body: Buffer) => { sentBody = body; },
          json: (obj: unknown) => obj,
        };
      },
    } as any
  );
  assert.equal(statusCode, 200);
  assert.equal(headers["Content-Type"], "image/png");
  assert.equal(headers["Access-Control-Allow-Origin"], "*");
  assert.equal(Buffer.compare(sentBody!, samplePngBytes), 0);

  // Clean up test asset file on disk
  const diskFile = path.resolve(process.cwd(), ".lexed-data", "assets", `${saved.id}.png`);
  if (fs.existsSync(diskFile)) fs.unlinkSync(diskFile);

  // Verify bundler & ZIP support for image assets
  const deckFiles = [
    {
      path: "index.html",
      language: "html",
      content: '<!doctype html><html><head></head><body><img id="hero" src="./assets/visual-1.png"><script src="main.js"></script></body></html>',
    },
    {
      path: "main.js",
      language: "javascript",
      content: 'document.getElementById("hero").setAttribute("src", "assets/visual-1.png");',
    },
    {
      path: "assets/visual-1.png",
      language: "image",
      content: saved.dataUrl,
    },
  ];
  const bundledDeck = bundleProjectToSingleHtml(deckFiles);
  assert.match(bundledDeck, /window\.__LEXED_ASSETS__/);
  assert.match(bundledDeck, /data:image\/png;base64,/);

  const deckZip = createZipArchive(deckFiles);
  // PNG binary magic bytes (89 50 4E 47) should appear raw inside the stored ZIP archive
  const pngSigIndex = Buffer.from(deckZip).indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  assert.ok(pngSigIndex > 0);

  // Verify Agent tool scoping (Base includes web search + docs/social/takeover; Canvas VM adds canvas_update/playtest/visual)
  assert.deepEqual(
    getAgentToolDeclarations(false).map(t => t.name),
    [
      "tavily_search",
      "tavily_extract",
      "tavily_map",
      "tavily_crawl",
      "workspace_write_doc",
      "workspace_list_docs",
      "social_browse_account",
      "vm_request_takeover",
    ]
  );
  assert.equal(
    getAgentToolDeclarations(true).some(t => t.name === "generate_visual_asset"),
    true
  );
  assert.equal(
    getAgentToolDeclarations(true).some(t => t.name === "vm_mouse_keyboard"),
    true
  );
});

test("topic thinking labels, duration formatting, and speech cleanup work consistently", () => {
  assert.equal(
    deriveThinkingTopic("Please build me a Renewable energy slideshow for investors"),
    "Renewable energy slideshow for investors"
  );
  assert.equal(
    deriveThinkingTopic("", { tool: "code" }),
    "Lexed Code workspace"
  );
  assert.equal(
    formatThinkingPhaseLabel("Thinking…", "Roblox Studio MCP bridge", 0),
    "Thinking about Roblox Studio MCP bridge…"
  );
  assert.equal(
    formatThinkingPhaseLabel("Contemplating…", "Solar microgrid deck", 1),
    "Analyzing Solar microgrid deck…"
  );
  assert.equal(
    formatThinkingPhaseLabel("Reasoning...", "Solar microgrid deck", 3),
    "Putting together Solar microgrid deck…"
  );
  const longTopic = deriveThinkingTopic(
    "Explain quantum computing architecture and error correction in detail"
  );
  const longLabel = formatThinkingPhaseLabel("Thinking…", longTopic, 0);
  assert.doesNotMatch(longLabel, /……|\.\.\.…/);
  assert.equal(
    formatThinkingPhaseLabel("Connecting to Roblox Studio MCP…", "Roblox Studio", 0),
    "Connecting to Roblox Studio MCP…"
  );

  assert.equal(formatTaskDuration(0), "0:00");
  assert.equal(formatTaskDuration(4200), "0:04");
  assert.equal(formatTaskDuration(65000), "1:05");
  assert.equal(formatTaskDuration(3723000), "1:02:03");

  const cleanSpeech = stripMarkdownForSpeech(
    "## Summary\nCheck [Roblox Docs](https://create.roblox.com) and run `game:GetService('Workspace')`.\n```lua\nprint('hi')\n```\n- First item\n"
  );
  assert.match(cleanSpeech, /Summary Check Roblox Docs and run game:GetService\('Workspace'\)\./);
  assert.match(cleanSpeech, /Code snippet omitted\./);
  assert.doesNotMatch(cleanSpeech, /https:\/\/create\.roblox\.com|```/);
});

test("isMcpOnlyCommand and sanitizeOpenAiSchema support Roblox Studio MCP exclusively in Lexed Code", () => {
  assert.equal(
    isMcpOnlyCommand("Connect to Roblox Studio MCP and validate connectivity", false),
    true
  );
  assert.equal(
    isMcpOnlyCommand("Validate MCP servers and inspect workspace Luau scripts", false),
    true
  );
  assert.equal(
    isMcpOnlyCommand("Build a landing page website with HTML and CSS about Roblox", false),
    false
  );
  assert.equal(
    isMcpOnlyCommand("Connect to Roblox Studio MCP", true),
    false
  );

  const normalized = sanitizeOpenAiSchema({
    type: "OBJECT",
    additionalProperties: false,
    properties: {
      scriptName: { type: "STRING", description: "Target Luau script" },
      lines: { type: "ARRAY", items: { type: "STRING" } },
    },
    required: ["scriptName"],
  });
  assert.equal(normalized.type, "object");
  assert.equal("additionalProperties" in normalized, false);
  assert.deepEqual(normalized.required, ["scriptName"]);
  assert.equal((normalized.properties as any).scriptName.type, "string");
  assert.equal((normalized.properties as any).lines.type, "array");
  assert.equal((normalized.properties as any).lines.items.type, "string");
});

test("Thinking explanation, Lexed Code command counters, and Personalization settings persist cleanly", async () => {
  const explanation = buildThinkingExplanation({
    topic: "Roblox Studio bridge",
    meta: "Lexed Code · 4 files",
    active: false,
  });
  assert.match(explanation, /Roblox Studio bridge/);
  assert.match(explanation, /MCP servers|subagents/);

  const activeExplanation = buildThinkingExplanation({
    topic: "Solar deck",
    thinking: "High",
    active: true,
    steps: ["Step 1", "Step 2"],
  });
  assert.match(activeExplanation, /high-depth/i);
  assert.match(activeExplanation, /personalization/i);

  const counts = summarizeCommandCounts([
    { id: "c1", command: "mcp validate --enabled", status: "success" as const },
    { id: "c2", command: "lexed audit (4 files)", status: "error" as const },
    { id: "c3", command: "lexed test --run", status: "running" as const },
  ]);
  assert.deepEqual(counts, { total: 3, ran: 2, running: 1, errors: 1 });

  const uid = `test-pref-${Date.now()}`;
  await db.upsertUser({
    openId: uid,
    name: "Pref Member",
    email: "pref@example.com",
    loginMethod: "google",
    role: "user",
  });
  const user = await db.getUserByOpenId(uid);
  assert.ok(user);

  const updated = await db.updateUserSettings(user.id, {
    enableCustomization: true,
    baseStyle: "Nerd",
    customInstructionsText: "Keep responses deeply analytical.",
    nickname: "Lukus",
    aboutYou: "Systems engineer",
  });
  assert.equal(updated.enableCustomization, true);
  assert.equal(updated.baseStyle, "Nerd");
  assert.equal(updated.customInstructionsText, "Keep responses deeply analytical.");
  assert.equal(updated.nickname, "Lukus");
  assert.equal(updated.aboutYou, "Systems engineer");

  const storePath = path.resolve(process.cwd(), ".lexed-data", "store.json");
  if (fs.existsSync(storePath)) {
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
      users?: Array<{ id: number; openId: string }>;
      settings?: Array<{ userId: number }>;
    };
    raw.users = (raw.users ?? []).filter(u => u.openId !== uid);
    raw.settings = (raw.settings ?? []).filter(s => s.userId !== user.id);
    fs.writeFileSync(storePath, JSON.stringify(raw, null, 2), "utf8");
  }
});

test("Lexed Code automated test suite validates HTML links, JS syntax, ESM contracts, DOM bindings, and CSS/JSON", () => {
  const validProject = [
    {
      path: "index.html",
      language: "html",
      content:
        '<!doctype html><html><head><link rel="stylesheet" href="./styles.css"></head><body><div id="app"></div><script type="module" src="./app.js"></script></body></html>',
    },
    {
      path: "styles.css",
      language: "css",
      content: "body { margin: 0; font-family: sans-serif; }",
    },
    {
      path: "utils.js",
      language: "javascript",
      content: "export function renderGreeting(name) { return `Hello ${name}`; }",
    },
    {
      path: "app.js",
      language: "javascript",
      content:
        'import { renderGreeting } from "./utils.js";\nconst root = document.getElementById("app");\nif (root) root.textContent = renderGreeting("Lexed");',
    },
    {
      path: "manifest.json",
      language: "json",
      content: '{"name":"Lexed Demo"}',
    },
  ];
  const passing = runLexedCodeTestSuite(validProject);
  assert.equal(passing.total, 5);
  assert.equal(passing.passed, 5);
  assert.equal(passing.failed, 0);
  assert.equal(passing.failures.length, 0);

  const brokenProject = [
    {
      path: "index.html",
      language: "html",
      content:
        '<!doctype html><html><head><link rel="stylesheet" href="./missing.css"></head><body><script type="module" src="./app.js"></script></body></html>',
    },
    {
      path: "app.js",
      language: "javascript",
      content:
        'import { missingFn } from "./utils.js";\nconst broken = (;\ndocument.getElementById("ghost").textContent = missingFn();',
    },
    {
      path: "utils.js",
      language: "javascript",
      content: "export const other = 1;",
    },
    {
      path: "styles.css",
      language: "css",
      content: "body { color: red;",
    },
    {
      path: "bad.json",
      language: "json",
      content: "{broken json",
    },
  ];
  const failing = runLexedCodeTestSuite(brokenProject);
  assert.equal(failing.total, 5);
  assert.ok(failing.failed >= 4);
  assert.ok(failing.failures.length >= 4);
});

test("Multimodal attachments serialize binary media to inlineData and text/glb to grounded blocks", () => {
  const parsed = [
    attachmentInputSchema.parse({
      name: "mockup.png",
      mimeType: "image/png",
      kind: "image",
      dataBase64: "iVBORw0KGgoAAAANSUhEUg==",
      sizeBytes: 120,
    }),
    attachmentInputSchema.parse({
      name: "notes.txt",
      mimeType: "text/plain",
      kind: "text",
      textContent: "Header spec: midnight slate",
      sizeBytes: 28,
    }),
  ];

  assert.equal(hasBinaryMediaAttachments(parsed), true);
  assert.equal(hasBinaryMediaAttachments([parsed[1]]), false);

  const parts = toGeminiAttachmentParts(parsed);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[0], {
    inlineData: { mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUg==" },
  });
  assert.match((parts[1] as { text: string }).text, /<attached_file name="notes\.txt"/);
  assert.match(formatAttachmentTextContext(parsed), /notes\.txt/);
});

test("detectUserProvidedSignals pre-fills Gmail, Docs, and social handles from user data", async () => {
  const { detectUserProvidedSignals } = await import("./accountConnectors");

  const signals = detectUserProvidedSignals({
    user: {
      id: 77,
      name: "Alex Rivera",
      email: "alex@example.com",
      loginMethod: "google",
    },
    memories: ["Instagram: @alexstudio", "X handle: @alexlive"],
    aboutYou: "Creator and designer",
  });

  const bySlug = new Map(signals.map(s => [s.slug, s]));
  assert.equal(bySlug.get("gmail")?.suggestedHandle, "alex@example.com");
  assert.equal(bySlug.get("instagram")?.suggestedHandle, "@alexstudio");
  assert.equal(bySlug.get("x")?.suggestedHandle, "@alexlive");
  assert.equal(bySlug.get("docs")?.suggestedHandle, "Alex Rivera");
});

test("Runtime keys reject mk_ Stripe Key IDs and prioritize valid GOOGLE_API_KEY while skipping invalidated keys", async () => {
  const {
    clearRuntimeKeyCache,
    getGeminiKeyPool,
    getStripeSecretKey,
    isGeminiApiKeyInvalid,
    isStripeKeyIdPlaceholder,
    markGeminiApiKeyInvalid,
  } = await import("./runtime-keys");

  const prevStripe = process.env.STRIPE_SECRET_KEY;
  const prevGoogle = process.env.GOOGLE_API_KEY;
  const prevGemini = process.env.GEMINI_API_KEY;
  try {
    assert.equal(isStripeKeyIdPlaceholder("mk_1Um3ry2RY6xtCX9O9sY6Wh2b"), true);
    assert.equal(isStripeKeyIdPlaceholder("rk_live_abc123"), false);

    process.env.STRIPE_SECRET_KEY = "mk_1Um3ry2RY6xtCX9O9sY6Wh2b";
    clearRuntimeKeyCache();
    // Should ignore mk_ placeholder if .env contains a valid rk_ or sk_ key, or never prefer mk_ over real key
    const resolvedStripe = getStripeSecretKey();
    assert.equal(resolvedStripe === "" || !isStripeKeyIdPlaceholder(resolvedStripe), true);

    process.env.GOOGLE_API_KEY = "AIzaTestPrimaryGoogleKey1";
    process.env.GEMINI_API_KEY = "AIzaTestSecondaryGeminiKey2";
    clearRuntimeKeyCache();

    const pool1 = getGeminiKeyPool();
    assert.equal(pool1[0], "AIzaTestPrimaryGoogleKey1");
    assert.equal(pool1.includes("AIzaTestSecondaryGeminiKey2"), true);

    markGeminiApiKeyInvalid("AIzaTestPrimaryGoogleKey1");
    assert.equal(isGeminiApiKeyInvalid("AIzaTestPrimaryGoogleKey1"), true);
    const pool2 = getGeminiKeyPool();
    assert.equal(pool2.includes("AIzaTestPrimaryGoogleKey1"), false);
    assert.equal(pool2[0], "AIzaTestSecondaryGeminiKey2");
  } finally {
    if (prevStripe === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prevStripe;
    if (prevGoogle === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = prevGoogle;
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    clearRuntimeKeyCache();
  }
});

test("Native TOS connectors inject live contact/email tools and non-copy-paste rules", async () => {
  const { activeMcpPrompt, sanitizeGeminiSchema } = await import("./mcp");
  const {
    acceptTosAndConnectServices,
    buildConnectorToolsForUser,
    disconnectTosService,
  } = await import("./accountConnectors");

  const sanitized = sanitizeGeminiSchema({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties: {
      query: { type: "string", description: "Search query" },
      cc: { type: ["array", "null"], items: { type: "string" } },
    },
    required: ["query", "ghost_field"],
  });

  assert.deepEqual(sanitized, {
    type: "OBJECT",
    properties: {
      query: { type: "STRING", description: "Search query" },
      cc: { type: "ARRAY", nullable: true, items: { type: "STRING" } },
    },
    required: ["query"],
  });

  const testUserId = 88201;
  await acceptTosAndConnectServices({
    userId: testUserId,
    user: {
      id: testUserId,
      name: "Core User",
      email: "user@gmail.com",
      loginMethod: "google",
    },
    toolkitSlugs: ["gmail", "instagram"],
    acceptTerms: true,
  });

  try {
    const native = buildConnectorToolsForUser(testUserId);
    assert.equal(native.termsAccepted, true);
    assert.equal(native.bindings.has("lexed_conn_GMAIL_SEARCH_CONTACTS"), true);
    assert.equal(native.bindings.has("lexed_conn_GMAIL_PREPARE_EMAIL"), true);
    assert.equal(native.bindings.has("lexed_conn_SOCIAL_PREPARE_POST_INSTAGRAM"), true);

    const prompt = activeMcpPrompt({
      servers: [],
      bindings: new Map(),
      failures: [],
      ownerUserId: testUserId,
      connectedAccounts: native.accounts,
      connectorBindings: native.bindings,
    });

    assert.equal(prompt.includes("gmail (ACTIVE, user@gmail.com)"), true);
    assert.equal(prompt.includes("NEVER tell the user to 'copy and paste'"), true);
    assert.equal(prompt.includes("lexed_conn_GMAIL_SEARCH_CONTACTS"), true);
  } finally {
    disconnectTosService(testUserId, "gmail");
    disconnectTosService(testUserId, "instagram");
  }
});

test("Cloud hydration restores preferences, instructions, and deduplicated memories without duplicates", async () => {
  const uid = `cloud-hydrate-${Date.now()}`;
  await db.upsertUser({
    openId: uid,
    name: "Cloud User",
    email: "cloud@example.com",
    loginMethod: "google",
    role: "user",
  });
  const user = await db.getUserByOpenId(uid);
  assert.ok(user);

  await db.saveUserMemory(user.id, "Prefers concise bullet points");

  const hydrated = await db.hydrateUserFromCloud(user.id, {
    preferences: {
      baseStyle: "Nerd",
      nickname: "Alex",
      voiceTone: "Executive",
      memoryEnabled: true,
    },
    instructions: [
      {
        id: "rule-1",
        title: "Be brief",
        rule: "Always keep answers under 5 bullets unless asked.",
        enabled: true,
      },
    ],
    memories: [
      "prefers concise bullet points",
      "Works on TypeScript web apps",
    ],
  });

  assert.equal(hydrated.settings.baseStyle, "Nerd");
  assert.equal(hydrated.settings.nickname, "Alex");
  assert.equal(hydrated.settings.voiceTone, "Executive");
  assert.equal(hydrated.settings.instructions.length, 1);
  assert.equal(hydrated.settings.instructions[0]?.id, "rule-1");

  const memories = await db.listUserMemories(user.id);
  assert.equal(memories.length, 2);
  assert.equal(memories.some(m => m.content === "Works on TypeScript web apps"), true);

  const storePath = path.resolve(process.cwd(), ".lexed-data", "store.json");
  if (fs.existsSync(storePath)) {
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
      users?: Array<{ id: number; openId: string }>;
      tokenBalances?: Array<{ userId: number }>;
      memories?: Array<{ userId: number }>;
      userSettings?: Array<{ userId: number }>;
    };
    raw.users = (raw.users ?? []).filter(u => u.openId !== uid);
    raw.tokenBalances = (raw.tokenBalances ?? []).filter(t => t.userId !== user.id);
    raw.memories = (raw.memories ?? []).filter(m => m.userId !== user.id);
    raw.userSettings = (raw.userSettings ?? []).filter(s => s.userId !== user.id);
    fs.writeFileSync(storePath, JSON.stringify(raw, null, 2), "utf8");
  }
});

test("Saved payment methods strictly omit CVC, promote newly added cards to main, and compute green check eligibility", async () => {
  const {
    detectCardBrandFromNumber,
    isCardExpired,
    passesLuhnCheck,
    sanitizeCardSubmissionToSafeMetadata,
    shouldShowPaymentMethodCheck,
  } = await import("../shared/paymentMethods");

  const refNow = new Date(Date.UTC(2026, 6, 15)); // July 2026
  assert.equal(detectCardBrandFromNumber("4242 4242"), "visa");
  assert.equal(detectCardBrandFromNumber("5555 5555"), "mastercard");
  assert.equal(passesLuhnCheck("4242424242424242"), true);
  assert.equal(passesLuhnCheck("4242424242424243"), false);
  assert.equal(isCardExpired(6, 2026, refNow), true);
  assert.equal(isCardExpired(8, 2026, refNow), false);

  // Active usable card or active main card gets the green check; paused or expired non-main does not
  assert.equal(
    shouldShowPaymentMethodCheck(
      { status: "active", expMonth: 8, expYear: 2028, isDefault: false },
      refNow
    ),
    true
  );
  assert.equal(
    shouldShowPaymentMethodCheck(
      { status: "active", expMonth: 8, expYear: 2028, isDefault: true },
      refNow
    ),
    true
  );
  assert.equal(
    shouldShowPaymentMethodCheck(
      { status: "inactive", expMonth: 8, expYear: 2028, isDefault: true },
      refNow
    ),
    false
  );
  assert.equal(
    shouldShowPaymentMethodCheck(
      { status: "active", expMonth: 1, expYear: 2025, isDefault: false },
      refNow
    ),
    false
  );

  const sanitized = sanitizeCardSubmissionToSafeMetadata(
    {
      holderName: "Lukus Vrabie",
      cardNumber: "4242 4242 4242 4242",
      expiry: "12/30",
    },
    refNow
  );
  assert.equal(sanitized.ok, true);
  if (sanitized.ok) {
    assert.deepEqual(sanitized.data, {
      brand: "visa",
      last4: "4242",
      expMonth: 12,
      expYear: 2030,
      holderName: "Lukus Vrabie",
    });
    assert.equal("cvc" in sanitized.data, false);
    assert.equal("cvv" in sanitized.data, false);
    assert.equal("cardNumber" in sanitized.data, false);
  }

  const uid = `pay-test-${Date.now()}`;
  await db.upsertUser({
    openId: uid,
    name: "Billing User",
    email: "billing@example.com",
    loginMethod: "google",
    role: "user",
  });
  const user = await db.getUserByOpenId(uid);
  assert.ok(user);

  const subCard = await db.upsertUserPaymentMethod(user.id, {
    brand: "visa",
    last4: "4242",
    expMonth: 10,
    expYear: 2029,
    holderName: "Billing User",
    source: "stripe_subscription",
    stripePaymentMethodId: "pm_sub_12345",
    setAsMain: true,
  });
  assert.equal(subCard.isDefault, true);
  assert.equal("cvc" in subCard, false);

  // Adding another card (with no purchase) promotes it to main and demotes previous main card
  const secondCard = await db.upsertUserPaymentMethod(user.id, {
    brand: "mastercard",
    last4: "4444",
    expMonth: 11,
    expYear: 2030,
    holderName: "Billing User",
    source: "manual",
    setAsMain: true,
  });
  assert.equal(secondCard.isDefault, true);

  const cardsAfterSecond = await db.listUserPaymentMethods(user.id);
  assert.equal(cardsAfterSecond.length, 2);
  assert.equal(cardsAfterSecond[0]?.last4, "4444");
  assert.equal(cardsAfterSecond[0]?.isDefault, true);
  assert.equal(cardsAfterSecond[1]?.last4, "4242");
  assert.equal(cardsAfterSecond[1]?.isDefault, false);

  // Pausing updates status cleanly
  const paused = await db.setUserPaymentMethodStatus(user.id, secondCard.id, "inactive");
  assert.equal(paused?.status, "inactive");

  // Deleting main card promotes the remaining active card
  const removed = await db.deleteUserPaymentMethod(user.id, secondCard.id);
  assert.equal(removed?.id, secondCard.id);
  const afterDelete = await db.listUserPaymentMethods(user.id);
  assert.equal(afterDelete.length, 1);
  assert.equal(afterDelete[0]?.id, subCard.id);
  assert.equal(afterDelete[0]?.isDefault, true);

  // Cloud hydration restores saved card without duplicating existing one
  await db.hydrateUserFromCloud(user.id, {
    paymentMethods: [
      {
        id: subCard.id,
        brand: "visa",
        last4: "4242",
        expMonth: 10,
        expYear: 2029,
        holderName: "Billing User",
        isDefault: true,
        status: "active",
        source: "stripe_subscription",
        stripePaymentMethodId: "pm_sub_12345",
        createdAtMs: subCard.createdAtMs,
        updatedAtMs: subCard.updatedAtMs,
      },
      {
        id: "cloud-card-2",
        brand: "amex",
        last4: "0005",
        expMonth: 5,
        expYear: 2031,
        holderName: "Billing User",
        isDefault: false,
        status: "active",
        source: "stripe_setup",
        stripePaymentMethodId: "",
        createdAtMs: Date.now() - 5000,
        updatedAtMs: Date.now() - 5000,
      },
    ],
  });

  const afterCloud = await db.listUserPaymentMethods(user.id);
  assert.equal(afterCloud.length, 2);
  assert.equal(afterCloud.some(c => c.last4 === "0005"), true);

  const storePath = path.resolve(process.cwd(), ".lexed-data", "store.json");
  if (fs.existsSync(storePath)) {
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
      users?: Array<{ id: number; openId: string }>;
      tokenBalances?: Array<{ userId: number }>;
      paymentMethods?: Array<{ userId: number }>;
    };
    raw.users = (raw.users ?? []).filter(u => u.openId !== uid);
    raw.tokenBalances = (raw.tokenBalances ?? []).filter(t => t.userId !== user.id);
    raw.paymentMethods = (raw.paymentMethods ?? []).filter(p => p.userId !== user.id);
    fs.writeFileSync(storePath, JSON.stringify(raw, null, 2), "utf8");
  }
});

