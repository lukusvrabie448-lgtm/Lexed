import { GoogleGenAI } from "@google/genai";
import { getGeminiKeyPool } from "./runtime-keys";

const USER_AGENT_HEADERS = {
  "User-Agent": "aistudio-build",
};

export function getGeminiApiKey(): string | undefined {
  const pool = getGeminiKeyPool();
  return pool[0] ? pool[0] : undefined;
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

export const ai = createAiClient(process.env.GEMINI_API_KEY);

// Live API (BidiGenerateContent) and /voices require v1beta on @google/genai >= 3.0.0.
export const liveAi = createLiveAiClient(process.env.GEMINI_API_KEY);

// speechMetadata and speechConfig require v1beta on @google/genai >= 3.0.0.
export const ttsAi = createTtsAiClient(process.env.GEMINI_API_KEY);
