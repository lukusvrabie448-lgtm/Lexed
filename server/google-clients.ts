import { GoogleGenAI } from "@google/genai";
import { getGeminiKeyPool } from "./runtime-keys";
import { scalableKeyPool } from "./scalableKeyPool";

const USER_AGENT_HEADERS = {
  "User-Agent": "aistudio-build",
};

export function getOrderedGeminiKeys(): string[] {
  return scalableKeyPool.orderKeys("gemini", getGeminiKeyPool());
}

export function getGeminiApiKey(): string | undefined {
  const ordered = getOrderedGeminiKeys();
  return ordered[0] ? ordered[0] : undefined;
}

export function createAiClient(apiKey = getGeminiApiKey()) {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: USER_AGENT_HEADERS,
    },
  });
}

export function createLiveAiClient(apiKey = getGeminiApiKey()) {
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      headers: USER_AGENT_HEADERS,
    },
  });
}

export function createTtsAiClient(apiKey = getGeminiApiKey()) {
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      headers: USER_AGENT_HEADERS,
    },
  });
}

export function createMediaBetaAiClient(apiKey = getGeminiApiKey()) {
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      timeout: 300_000,
      headers: USER_AGENT_HEADERS,
    },
  });
}

export const ai = createAiClient(getGeminiApiKey());

// Live API (BidiGenerateContent) and /voices require v1beta on @google/genai >= 3.0.0.
export const liveAi = createLiveAiClient(getGeminiApiKey());

// speechMetadata and speechConfig require v1beta on @google/genai >= 3.0.0.
export const ttsAi = createTtsAiClient(getGeminiApiKey());

// Omni Flash video and v1beta image features require v1beta with an extended timeout.
export const mediaBetaAi = createMediaBetaAiClient(getGeminiApiKey());
