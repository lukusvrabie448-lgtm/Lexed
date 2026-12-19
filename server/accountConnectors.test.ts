import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  acceptTosAndConnectServices,
  buildConnectorToolsForUser,
  buildSocialSnapshotForUser,
  detectUserProvidedSignals,
  disconnectTosService,
  executeNativeConnectorTool,
} from "./accountConnectors";
import { addConnectedAccountDoc, listWorkspaceDocs } from "./db";

describe("accountConnectors (TOS-gated native data system)", () => {
  it("keeps tools locked until Terms of Service are accepted", async () => {
    const uid = 95001;
    await assert.rejects(
      acceptTosAndConnectServices({
        userId: uid,
        toolkitSlugs: ["docs"],
        acceptTerms: false,
      }),
      /accept the Terms of Service/i
    );

    const before = buildConnectorToolsForUser(uid);
    assert.equal(before.termsAccepted, false);
    assert.equal(before.bindings.size, 0);

    const unsyncedSnapshot = buildSocialSnapshotForUser({
      userId: uid,
      service: "instagram",
      userName: "Maya Lin",
      userEmail: "maya@studio.io",
    });
    assert.equal(unsyncedSnapshot.connected, false);
    assert.equal(unsyncedSnapshot.needsTakeover, true);
  });

  it("connects services after TOS consent, persists docs, and serves social snapshots", async () => {
    const uid = 95002;
    const signals = detectUserProvidedSignals({
      user: {
        id: uid,
        name: "Maya Lin",
        email: "maya@studio.io",
        loginMethod: "google",
      },
      memories: ["Instagram handle @mayalin.art"],
    });
    assert.equal(signals.find(s => s.slug === "gmail")?.suggestedHandle, "maya@studio.io");
    assert.equal(signals.find(s => s.slug === "instagram")?.suggestedHandle, "@mayalin.art");

    await acceptTosAndConnectServices({
      userId: uid,
      user: {
        id: uid,
        name: "Maya Lin",
        email: "maya@studio.io",
        loginMethod: "google",
      },
      toolkitSlugs: ["docs", "instagram", "gmail"],
      accountHandle: "@mayalin.art",
      acceptTerms: true,
    });

    try {
      const active = buildConnectorToolsForUser(uid);
      assert.equal(active.termsAccepted, true);
      const docBinding = active.bindings.get("lexed_conn_DOCS_WRITE_DOCUMENT");
      assert.ok(docBinding);

      const writeRes = (await executeNativeConnectorTool({
        userId: uid,
        binding: docBinding,
        args: {
          title: "Launch Brief",
          content: "# Launch Brief\nReady for Galaxe 1.",
        },
      })) as { saved: boolean; document: { title: string } };
      assert.equal(writeRes.saved, true);
      assert.equal(writeRes.document.title, "Launch Brief");

      // Also verify direct workspace doc helper
      addConnectedAccountDoc(uid, {
        title: "Social Calendar",
        content: "Friday reel post",
        service: "instagram",
      });
      const docs = listWorkspaceDocs(uid);
      assert.ok(docs.some(d => d.title === "Launch Brief"));
      assert.ok(docs.some(d => d.title === "Social Calendar"));

      const snap = buildSocialSnapshotForUser({
        userId: uid,
        service: "instagram",
        section: "feed",
        userName: "Maya Lin",
        userEmail: "maya@studio.io",
      });
      assert.equal(snap.connected, true);
      assert.equal(snap.termsAccepted, true);
      assert.equal(snap.needsTakeover, false);
      assert.equal(snap.accountLabel, "@mayalin.art");
      assert.ok(snap.items.length >= 2);
    } finally {
      disconnectTosService(uid, "docs");
      disconnectTosService(uid, "instagram");
      disconnectTosService(uid, "gmail");
    }
  });
});
