import test from "node:test";
import assert from "node:assert/strict";
import {
  checkFeatureSwitch,
  inferConversationFeature,
  resolveOutgoingFeature,
} from "../shared/chatFeatureLock";
import { normalizeMotionVideoPlan } from "../shared/motionVideo";
import {
  GROQ_ORPHEUS_VOICES,
  formatOrpheusTextWithTone,
  isValidVoiceId,
  listVoices,
  normalizeGoogleVoices,
  resolveVoiceTonePreset,
} from "./speech";
import { normalizeStoryboardShots } from "./media";
import { isTimestampExpiredByMonths } from "./db";

test("checkFeatureSwitch allows any feature on unlocked chat and same feature on locked chat", () => {
  assert.deepEqual(checkFeatureSwitch(null, "video"), {
    allowed: true,
    currentFeature: null,
    targetFeature: "video",
  });
  assert.deepEqual(checkFeatureSwitch("video", "video"), {
    allowed: true,
    currentFeature: "video",
    targetFeature: "video",
  });
});

test("checkFeatureSwitch blocks mixing features and advises user a new chat will be made", () => {
  const blocked = checkFeatureSwitch("video", "research");
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) {
    assert.equal(blocked.currentFeature, "video");
    assert.equal(blocked.targetFeature, "research");
    assert.match(blocked.reason, /Lexed Reel/);
    assert.match(blocked.reason, /Deep Research/);
    assert.match(blocked.reason, /new chat will be made/i);
  }
});

test("inferConversationFeature detects legacy threads cleanly", () => {
  assert.equal(inferConversationFeature({ messages: [] }), null);
  assert.equal(
    inferConversationFeature({
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "ok", meta: "Create video" },
      ],
    }),
    "video"
  );
  assert.equal(
    inferConversationFeature({
      messages: [
        { role: "user", content: "research Mars" },
        { role: "assistant", content: "report", meta: "Deep Research · High" },
      ],
    }),
    "research"
  );
  assert.equal(
    inferConversationFeature({
      messages: [{ role: "assistant", content: "", swarm: { files: [] } }],
    }),
    "code"
  );
});

test("resolveOutgoingFeature routes commands, tools, and auto-intent safely", () => {
  const videoAuto = resolveOutgoingFeature({
    rawPrompt: "Create a video of ocean waves at dusk",
    activeTool: null,
    agentMode: false,
    liveChat: false,
    lockedFeature: null,
  });
  assert.equal(videoAuto.targetFeature, "video");
  assert.equal(videoAuto.viaAutoIntent, "video");

  const codeProtected = resolveOutgoingFeature({
    rawPrompt: "Build a video player dashboard with animation",
    activeTool: "code",
    agentMode: false,
    liveChat: false,
    lockedFeature: "code",
  });
  assert.equal(codeProtected.targetFeature, "code");

  // Leaving Live chat behaves like a normal chat and permits switching to any other feature
  assert.equal(inferConversationFeature({ lockedFeature: "live", messages: [{ role: "assistant", content: "hi", meta: "Live chat · Atlas" }] }), "chat");
  assert.equal(checkFeatureSwitch("live", "research").allowed, true);
  assert.equal(checkFeatureSwitch("live", "code").allowed, true);
  assert.equal(checkFeatureSwitch("chat", "agent").allowed, true);
  const liveTurn = resolveOutgoingFeature({
    rawPrompt: "Tell me a story",
    activeTool: null,
    agentMode: false,
    liveChat: true,
    lockedFeature: null,
  });
  assert.equal(liveTurn.targetFeature, "chat");
});

test("normalizeMotionVideoPlan sanitizes malformed values and provides fallback layers", () => {
  const plan = normalizeMotionVideoPlan(
    {
      title: "  Solar Pulse  ",
      durationSec: 99,
      skyTop: "javascript:alert(1)",
      skyBottom: "#0c1428",
      elements: [
        {
          kind: "unknown_kind",
          color: "#38bdf8",
          xStart: -5,
          yStart: 0.5,
          xEnd: 5,
          yEnd: 0.4,
          scaleStart: 0.1,
          scaleEnd: 99,
        },
      ],
    },
    "Fallback prompt"
  );
  assert.equal(plan.title, "Solar Pulse");
  assert.equal(plan.durationSec, 8);
  assert.equal(plan.skyTop, "#060913");
  assert.equal(plan.skyBottom, "#0c1428");
  assert.equal(plan.elements[0]?.kind, "orb");
  assert.equal(plan.elements[0]?.xStart, -0.2);
  assert.equal(plan.elements[0]?.scaleEnd, 3);
});

test("normalizeGoogleVoices converts snake_case Google Voices payload and validates voice IDs", () => {
  const voices = normalizeGoogleVoices([
    {
      id: "achernar",
      display_name: "Achernar",
      gender: "female",
      pitch: "high",
      persona: "Storyteller & Narrator",
      language_code: "en-US",
      description: "Soft and calm",
    },
    {
      id: "achernar",
      display_name: "Duplicate",
    },
    {
      id: "kore",
      display_name: "Kore",
      gender: "female",
      accent: "General American",
    },
  ]);

  assert.equal(voices.length, 2);
  assert.equal(voices[0]?.id, "achernar");
  assert.equal(voices[0]?.group, "Female");
  assert.equal(voices[0]?.tone, "high · Storyteller & Narrator");
  assert.equal(voices[1]?.id, "kore");

  assert.equal(isValidVoiceId("achernar"), true);
  assert.equal(isValidVoiceId("Kore"), true);
  assert.equal(isValidVoiceId(""), false);
  assert.equal(isValidVoiceId("bad voice!"), false);
});

test("Orpheus tone formatting, Lexed Reel storyboard normalization, and auto-delete month expiry work cleanly", () => {
  assert.equal(resolveVoiceTonePreset("calm").id, "Calm");
  assert.equal(resolveVoiceTonePreset("unknown").id, "Warm");
  assert.equal(formatOrpheusTextWithTone("Hello Lexed", "Energetic"), "[cheerful] Hello Lexed");
  assert.equal(formatOrpheusTextWithTone("Brief summary", "Executive"), "Brief summary");

  const board = normalizeStoryboardShots(
    {
      title: "Neon Rain Tokyo",
      shots: [
        { visualPrompt: "Rain-slick Shibuya street reflecting neon kanji signs", cameraMove: "invalid-move" },
      ],
    },
    "Neon rain in Tokyo"
  );
  assert.equal(board.title, "Neon Rain Tokyo");
  assert.equal(board.shots.length, 3);
  assert.equal(board.shots[0]?.cameraMove, "dolly-in");

  const now = Date.UTC(2026, 6, 15);
  assert.equal(isTimestampExpiredByMonths(new Date(Date.UTC(2026, 0, 1)).toISOString(), 3, now), true);
  assert.equal(isTimestampExpiredByMonths(new Date(Date.UTC(2026, 5, 1)).toISOString(), 3, now), false);
  assert.equal(isTimestampExpiredByMonths(new Date(Date.UTC(2020, 0, 1)).toISOString(), null, now), false);
});

test("Voice catalog stays minimized (<= 6 options) with custom names while keeping provider IDs", async () => {
  assert.equal(GROQ_ORPHEUS_VOICES.length, 4);
  assert.deepEqual(
    GROQ_ORPHEUS_VOICES.map(v => ({ id: v.id, name: v.name })),
    [
      { id: "troy", name: "Atlas" },
      { id: "diana", name: "Clara" },
      { id: "daniel", name: "Marcus" },
      { id: "austin", name: "Leo" },
    ]
  );

  let payload: { voices?: Array<{ id: string; name: string }> } | null = null;
  await listVoices(
    { headers: {} } as any,
    {
      status: () => ({
        json: (body: any) => {
          payload = body;
          return body;
        },
      }),
    } as any
  );
  assert.ok(payload && Array.isArray(payload.voices));
  assert.ok(payload.voices.length > 0 && payload.voices.length <= 6);
  assert.equal(payload.voices.some(v => ["Vesper", "Solace", "Sora", "Caelum"].includes(v.name) || v.name.startsWith("Aura")), true);
  assert.equal(payload.voices.some(v => ["Aria", "Kairo"].includes(v.name)), true);
});

