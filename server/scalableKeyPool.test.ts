import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ScalableKeyPoolManager,
  SingleFlightCoalescer,
  TtlResponseCache,
  fingerprintApiKey,
} from "./scalableKeyPool";
import { collectIndexedEnvKeys, parseKeyPool } from "./runtime-keys";

describe("ScalableKeyPoolManager", () => {
  it("distributes load across keys using rotating cursor and active in-flight counts", () => {
    const manager = new ScalableKeyPoolManager();
    const keys = ["k-alpha", "k-beta", "k-gamma"];

    const firstOrder = manager.orderKeys("gemini", keys);
    const secondOrder = manager.orderKeys("gemini", keys);
    assert.notEqual(firstOrder[0], secondOrder[0]);

    // Hold two concurrent requests on k-alpha and one on k-beta; k-gamma must rank first
    const relA1 = manager.beginLease("gemini", "k-alpha");
    const relA2 = manager.beginLease("gemini", "k-alpha");
    const relB1 = manager.beginLease("gemini", "k-beta");

    const loadAware = manager.orderKeys("gemini", keys);
    assert.equal(loadAware[0], "k-gamma");
    assert.equal(loadAware[2], "k-alpha");

    relA1();
    relA1(); // idempotent release check
    relA2();
    relB1();

    const snap = manager.getPoolSnapshot("gemini", keys);
    assert.equal(snap.totalKeys, 3);
    assert.equal(snap.healthyKeys, 3);
    assert.equal(snap.activeRequests, 0);
  });

  it("demotes cooling keys and excludes invalid keys cleanly", () => {
    const manager = new ScalableKeyPoolManager();
    const keys = ["k-1", "k-2", "k-3"];

    manager.markRateLimited("groq", "k-1", 30_000, false);
    manager.markInvalid("groq", "k-2");

    const ordered = manager.orderKeys("groq", keys);
    assert.deepEqual(ordered, ["k-3", "k-1"]);

    const snap = manager.getPoolSnapshot("groq", keys);
    assert.equal(snap.healthyKeys, 1);
    assert.equal(snap.coolingKeys, 1);
    assert.equal(snap.invalidKeys, 1);
  });

  it("never exposes raw secrets in fingerprints", () => {
    const fp = fingerprintApiKey("AIzaSySuperSecretKey123456");
    assert.equal(fp.length, 10);
    assert.ok(!fp.includes("AIza"));
  });
});

describe("TtlResponseCache & SingleFlightCoalescer", () => {
  it("evicts oldest entries cleanly when exceeding capacity", () => {
    const cache = new TtlResponseCache<string>(2);
    cache.set("a", "one", 10_000);
    cache.set("b", "two", 10_000);
    assert.equal(cache.get("a"), "one"); // refreshes 'a', making 'b' oldest
    cache.set("c", "three", 10_000);

    assert.equal(cache.get("a"), "one");
    assert.equal(cache.get("b"), undefined);
    assert.equal(cache.get("c"), "three");
    assert.equal(cache.stats().size, 2);
  });

  it("coalesces identical in-flight requests into a single upstream invocation", async () => {
    const coalescer = new SingleFlightCoalescer();
    let invocations = 0;

    const task = () =>
      coalescer.run("shared-prompt-hash", async () => {
        invocations += 1;
        await new Promise(resolve => setTimeout(resolve, 15));
        return { ok: true, id: invocations };
      });

    const results = await Promise.all([task(), task(), task(), task()]);
    assert.equal(invocations, 1);
    assert.equal(coalescer.stats().coalescedCount, 3);
    assert.equal(coalescer.stats().activeInFlight, 0);
    for (const item of results) {
      assert.deepEqual(item, { ok: true, id: 1 });
    }
  });
});

describe("Indexed env & multi-key pool discovery", () => {
  it("discovers numbered shard env keys in ascending index order", () => {
    const discovered = collectIndexedEnvKeys(["GEMINI_API_KEY", "GOOGLE_API_KEY"], {
      GEMINI_API_KEY_10: "key-10",
      GEMINI_API_KEY_2: "key-2, key-2b",
      GOOGLE_API_KEY_1: "key-1",
      GEMINI_API_KEY_3: "key-2", // duplicate value should dedupe
    });
    assert.deepEqual(discovered, ["key-1", "key-2", "key-2b", "key-10"]);
  });

  it("splits comma, semicolon, and newline separated pools safely", () => {
    assert.deepEqual(parseKeyPool(" keyA ; keyB \n keyC, keyA "), ["keyA", "keyB", "keyC"]);
  });
});
