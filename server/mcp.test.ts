import { afterEach, describe, expect, it, vi } from "vitest";
import { sanitizeGeminiSchema } from "./mcp";
import { decryptVaultValue, encryptVaultValue } from "./vault-crypto";
import { assertSafeAgentTargetUrl, assertSafeMcpEndpoint, isPublicIpAddress } from "./network-safety";

afterEach(() => vi.unstubAllEnvs());

describe("MCP integration helpers", () => {
  it("recursively removes unsupported JSON Schema keywords and normalizes Gemini types", () => {
    const schema = sanitizeGeminiSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", description: "Search query", default: "", examples: ["hello"] },
        count: { type: "integer", minimum: 1, maximum: 10, $ref: "#/defs/count" },
        filters: { type: "array", items: { type: "string", additionalProperties: true } },
      },
      required: ["query"],
    });

    expect(schema).toEqual({
      type: "OBJECT",
      properties: {
        query: { type: "STRING", description: "Search query" },
        count: { type: "INTEGER", minimum: 1, maximum: 10 },
        filters: { type: "ARRAY", items: { type: "STRING" } },
      },
      required: ["query"],
    });
    expect(JSON.stringify(schema)).not.toMatch(/\$schema|additionalProperties|\$ref|default|examples/);
  });

  it("encrypts MCP auth material using authenticated encryption", () => {
    vi.stubEnv("LEXED_VAULT_ENCRYPTION_KEY", "unit-test-vault-key");
    const secret = JSON.stringify({ Authorization: "Bearer unit-test-token" });
    const encrypted = encryptVaultValue(secret);
    expect(encrypted).not.toContain("unit-test-token");
    expect(decryptVaultValue(encrypted)).toBe(secret);
    expect(() => decryptVaultValue(`${encrypted.slice(0, -4)}AAAA`)).toThrow();
  });

  it("requires an encryption key before storing credentials", () => {
    vi.stubEnv("LEXED_VAULT_ENCRYPTION_KEY", "");
    expect(() => encryptVaultValue("secret")).toThrow("LEXED_VAULT_ENCRYPTION_KEY");
  });

  it("rejects private/reserved MCP destinations while allowing public addresses", async () => {
    expect(isPublicIpAddress("8.8.8.8")).toBe(true);
    expect(isPublicIpAddress("10.0.0.2")).toBe(false);
    expect(isPublicIpAddress("169.254.169.254")).toBe(false);
    expect(isPublicIpAddress("2001:4860:4860::8888")).toBe(true);
    expect(isPublicIpAddress("::ffff:127.0.0.1")).toBe(false);
    expect(isPublicIpAddress("fc00::1")).toBe(false);
    await expect(assertSafeMcpEndpoint("https://127.0.0.1/mcp")).rejects.toThrow("Private, reserved, and link-local");
    await expect(assertSafeMcpEndpoint("http://localhost:3000/mcp")).resolves.toContain("localhost");
    await expect(assertSafeMcpEndpoint("http://example.com/mcp")).rejects.toThrow("MCP endpoints must use HTTPS");
  });

  it("allows Agent Mode extraction only from public HTTPS targets", async () => {
    await expect(assertSafeAgentTargetUrl("http://8.8.8.8/article")).rejects.toThrow("HTTPS");
    await expect(assertSafeAgentTargetUrl("https://user:pass@8.8.8.8/article")).rejects.toThrow("without credentials");
    await expect(assertSafeAgentTargetUrl("https://127.0.0.1/private")).rejects.toThrow("private, reserved, or link-local");
    await expect(assertSafeAgentTargetUrl("https://localhost/article")).rejects.toThrow("local or metadata");
    await expect(assertSafeAgentTargetUrl("https://8.8.8.8/article")).resolves.toContain("8.8.8.8");
  });
});
