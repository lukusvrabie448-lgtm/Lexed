export type LexedVoiceProfile = {
  id: string;
  name: string;
  group: "Female" | "Male" | "Neutral";
  tone: string;
  toneStyle: string;
  description: string;
  languageCode: string;
  provider: "groq" | "google" | "tavus";
  geminiPrebuiltName: "Orus" | "Aoede" | "Charon" | "Puck" | "Kore";
  promptHint: string;
};

/**
 * Curated Lexed voices:
 * Keeps Atlas unchanged as the flagship signature voice, while the rest rotate
 * cleanly across distinct vocal tones: Feminine British, Masculine Deep, and Male Energetic.
 */
export const LEXED_CORE_VOICES: LexedVoiceProfile[] = [
  {
    id: "troy",
    name: "Atlas",
    group: "Male",
    tone: "Warm · Studio",
    toneStyle: "Warm",
    description: "Signature balanced Lexed studio baritone",
    languageCode: "en-US",
    provider: "groq",
    geminiPrebuiltName: "Orus",
    promptHint: "warm, grounded, clear studio narrator",
  },
  {
    id: "diana",
    name: "Clara",
    group: "Female",
    tone: "Feminine British",
    toneStyle: "British",
    description: "Feminine British RP cadence — poised and articulate",
    languageCode: "en-GB",
    provider: "groq",
    geminiPrebuiltName: "Aoede",
    promptHint: "refined feminine British English pronunciation, poised, articulate, natural",
  },
  {
    id: "daniel",
    name: "Marcus",
    group: "Male",
    tone: "Masculine Deep",
    toneStyle: "Deep",
    description: "Masculine deep voice — calm low-register authority",
    languageCode: "en-US",
    provider: "groq",
    geminiPrebuiltName: "Charon",
    promptHint: "masculine deep gravelly baritone, measured, calm authority",
  },
  {
    id: "austin",
    name: "Leo",
    group: "Male",
    tone: "Male Energetic",
    toneStyle: "Energetic",
    description: "Male energetic voice — bright, fast, expressive",
    languageCode: "en-US",
    provider: "groq",
    geminiPrebuiltName: "Puck",
    promptHint: "male energetic upbeat delivery, bright, engaged, conversational",
  },
];

export const ROTATING_TONE_VOICES = LEXED_CORE_VOICES.filter(
  v => v.id !== "troy"
);

export function getNextRotatedVoice(currentVoiceId: string): LexedVoiceProfile {
  const idx = LEXED_CORE_VOICES.findIndex(
    v => v.id.toLowerCase() === currentVoiceId.toLowerCase()
  );
  if (idx === -1) return ROTATING_TONE_VOICES[0] ?? LEXED_CORE_VOICES[0];
  return LEXED_CORE_VOICES[(idx + 1) % LEXED_CORE_VOICES.length];
}

export function resolveVoiceProfile(voiceId?: string | null): LexedVoiceProfile {
  const clean = (voiceId ?? "").trim().toLowerCase();
  return (
    LEXED_CORE_VOICES.find(
      v => v.id.toLowerCase() === clean || v.name.toLowerCase() === clean
    ) ?? LEXED_CORE_VOICES[0]
  );
}
