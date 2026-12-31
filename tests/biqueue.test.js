const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

globalThis.self ??= globalThis;
require(path.join(__dirname, "../extension/lib/bitrans.js"));
require(path.join(__dirname, "../extension/lib/biqueue.js"));
const { createQueue, shouldTranslate } = globalThis.FTBiQueue;

test("shouldTranslate skips tiny, Chinese and non-word strings", () => {
  assert.ok(shouldTranslate("The quick brown fox jumps over the lazy dog."));
  assert.ok(!shouldTranslate("OK"));
  assert.ok(!shouldTranslate("Home"));
  assert.ok(!shouldTranslate("12,345 / 67.8"));
  assert.ok(!shouldTranslate("這是一段已經是中文的句子，不用翻譯 ok go"));
  assert.ok(!shouldTranslate("word ".repeat(1200)));
});

const tick = () => new Promise((r) => setTimeout(r, 0));

test("visible blocks go first, batched by items and chars", () => {
  const q = createQueue({ run: async () => {}, maxItems: 3, maxChars: 100 });
  q.add("near1", "a".repeat(10), 1);
  q.add("vis1", "b".repeat(10), 0);
  q.add("vis2", "c".repeat(95), 0);
  q.add("vis3", "d".repeat(10), 0);
  const b1 = q.takeBatch().map((i) => i.key);
  assert.deepStrictEqual(b1, ["vis3", "vis1", "near1"]);
  assert.deepStrictEqual(
    q.takeBatch().map((i) => i.key),
    ["vis2"],
  );
  assert.strictEqual(q.size, 0);
});

test("dropped (scrolled-away) blocks are never sent; re-add raises priority", () => {
  const q = createQueue({ run: async () => {}, maxItems: 1 });
  q.add("a", "x", 1);
  q.add("b", "y", 1);
  q.add("c", "z", 1);
  q.drop("a");
  q.add("c", "z", 0);
  assert.deepStrictEqual([q.takeBatch()[0].key, q.takeBatch()[0].key], ["c", "b"]);
});

test("concurrency cap is respected and queue drains", async () => {
  let running = 0,
    peak = 0,
    sent = 0;
  const release = [];
  const q = createQueue({
    concurrency: 3,
    maxItems: 2,
    run: (batch) =>
      new Promise((res) => {
        running++;
        peak = Math.max(peak, running);
        sent += batch.length;
        release.push(() => {
          running--;
          res();
        });
      }),
  });
  for (let i = 0; i < 20; i++) q.add(i, "text " + i, 1);
  q.pump();
  await tick();
  assert.strictEqual(q.active, 3);
  while (release.length) {
    release.shift()();
    await tick();
    await tick();
  }
  assert.strictEqual(peak, 3);
  assert.strictEqual(sent, 20);
  assert.strictEqual(q.size, 0);
});

test("failing batch does not stall the queue", async () => {
  let calls = 0;
  const q = createQueue({
    concurrency: 1,
    maxItems: 1,
    run: async () => {
      calls++;
      throw new Error("boom");
    },
  });
  q.add(1, "a b", 0);
  q.add(2, "c d", 0);
  q.pump();
  for (let i = 0; i < 10; i++) await tick();
  assert.strictEqual(calls, 2);
});

test("a hung batch is released after timeoutMs so later batches still run", async () => {
  let calls = 0;
  const q = createQueue({
    concurrency: 1,
    maxItems: 1,
    timeoutMs: 30,
    run: () => {
      calls++;
      return calls === 1 ? new Promise(() => {}) : Promise.resolve();
    },
  });
  q.add("hung", "aa bb");
  q.add("next", "cc dd");
  q.pump();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(calls, 2);
  assert.equal(q.active, 0);
});

test("same priority: newest item is sent first", () => {
  const q = createQueue({ run: async () => {}, maxItems: 1 });
  q.add("old", "aa bb", 0);
  q.add("new", "cc dd", 0);
  assert.equal(q.takeBatch()[0].key, "new");
});
