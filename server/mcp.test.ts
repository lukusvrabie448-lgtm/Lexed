import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activeMcpPrompt, sanitizeGeminiSchema } from "./mcp";
import {
  acceptTosAndConnectServices,
  buildConnectorToolsForUser,
  disconnectTosService,
} from "./accountConnectors";
import { decryptVaultValue, encryptVaultValue } from "./vault-crypto";
import { assertSafeMcpEndpoint, isPublicIpAddress } from "./network-safety";

describe("MCP & native connector helpers", () => {
  it("recursively removes unsupported JSON Schema keywords and normalizes Gemini types", () => {
    const schema = sanitizeGeminiSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", description: "Search query", default: "", examples: ["hello"] },
        cc: { type: ["array", "null"], items: { type: "string" } },
        count: { type: "integer", minimum: 1, maximum: 10, $ref: "#/defs/count" },
        filters: { type: "array", items: { type: "string", additionalProperties: true } },
      },
      required: ["query", "nonexistent_prop"],
    });

    assert.deepEqual(schema, {
      type: "OBJECT",
      properties: {
        query: { type: "STRING", description: "Search query" },
        cc: { type: "ARRAY", nullable: true, items: { type: "STRING" } },
        count: { type: "INTEGER", minimum: 1, maximum: 10 },
        filters: { type: "ARRAY", items: { type: "STRING" } },
      },
      required: ["query"],
    });
    assert.doesNotMatch(JSON.stringify(schema), /\$schema|additionalProperties|\$ref|default|examples/);
  });

  it("injects native Terms-of-Service connected tools and non-copy-paste rules", async () => {
    const testUserId = 90101;
    await acceptTosAndConnectServices({
      userId: testUserId,
      user: {
        id: testUserId,
        name: "Test Member",
        email: "user@gmail.com",
        loginMethod: "google",
      },
      toolkitSlugs: ["gmail", "docs"],
      acceptTerms: true,
    });

    try {
      const native = buildConnectorToolsForUser(testUserId);
      assert.equal(native.termsAccepted, true);
      assert.ok(native.bindings.has("lexed_conn_GMAIL_SEARCH_CONTACTS"));
      assert.ok(native.bindings.has("lexed_conn_GMAIL_PREPARE_EMAIL"));
      assert.ok(native.bindings.has("lexed_conn_DOCS_WRITE_DOCUMENT"));

      const prompt = activeMcpPrompt({
        servers: [],
        bindings: new Map(),
        failures: [],
        ownerUserId: testUserId,
        connectedAccounts: native.accounts,
        connectorBindings: native.bindings,
      });

      assert.ok(prompt.includes("gmail (ACTIVE, user@gmail.com)"));
      assert.ok(prompt.includes("NEVER tell the user to 'copy and paste'"));
      assert.ok(prompt.includes("lexed_conn_GMAIL_SEARCH_CONTACTS"));
    } finally {
      disconnectTosService(testUserId, "gmail");
      disconnectTosService(testUserId, "docs");
    }
  });

  it("encrypts MCP auth material using authenticated encryption", () => {
    const prevKey = process.env.LEXED_VAULT_ENCRYPTION_KEY;
    try {
      process.env.LEXED_VAULT_ENCRYPTION_KEY = "unit-test-vault-key";
      const secret = JSON.stringify({ Authorization: "Bearer unit-test-token" });
      const encrypted = encryptVaultValue(secret);
      assert.ok(!encrypted.includes("unit-test-token"));
      assert.equal(decryptVaultValue(encrypted), secret);
      assert.throws(() => decryptVaultValue(`${encrypted.slice(0, -4)}AAAA`));
    } finally {
      if (prevKey === undefined) delete process.env.LEXED_VAULT_ENCRYPTION_KEY;
      else process.env.LEXED_VAULT_ENCRYPTION_KEY = prevKey;
    }
  });

  it("requires an encryption key before storing credentials", () => {
    const prevKey = process.env.LEXED_VAULT_ENCRYPTION_KEY;
    try {
      process.env.LEXED_VAULT_ENCRYPTION_KEY = "";
      assert.throws(() => encryptVaultValue("secret"), /LEXED_VAULT_ENCRYPTION_KEY/);
    } finally {
      if (prevKey === undefined) delete process.env.LEXED_VAULT_ENCRYPTION_KEY;
      else process.env.LEXED_VAULT_ENCRYPTION_KEY = prevKey;
    }
  });

  it("rejects private/reserved MCP destinations while allowing public addresses", async () => {
    assert.equal(isPublicIpAddress("8.8.8.8"), true);
    assert.equal(isPublicIpAddress("10.0.0.2"), false);
    assert.equal(isPublicIpAddress("169.254.169.254"), false);
    assert.equal(isPublicIpAddress("2001:4860:4860::8888"), true);
    assert.equal(isPublicIpAddress("::ffff:127.0.0.1"), false);
    assert.equal(isPublicIpAddress("fc00::1"), false);
    await assert.rejects(
      assertSafeMcpEndpoint("https://127.0.0.1/mcp"),
      /Private, reserved, and link-local/
    );
    const localResult = await assertSafeMcpEndpoint("http://localhost:3000/mcp");
    assert.ok(localResult.includes("localhost"));
    await assert.rejects(
      assertSafeMcpEndpoint("http://example.com/mcp"),
      /MCP endpoints must use HTTPS/
    );
  });
});
