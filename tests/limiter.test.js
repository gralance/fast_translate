const test = require("node:test");
const assert = require("node:assert");
require("../extension/lib/limiter.js");
const { create } = globalThis.FTLimiter;

const deferred = () => {
  let resolve;
  const p = new Promise((r) => (resolve = r));
  return { p, resolve };
};
const tick = () => new Promise((r) => setImmediate(r));

test("never exceeds max, even when a new caller arrives as a slot is released", async () => {
  const lim = create(2);
  let running = 0,
    peak = 0;
  const gates = [];
  const job = () =>
    lim.run(null, async () => {
      running++;
      peak = Math.max(peak, running);
      const d = deferred();
      gates.push(d);
      await d.p;
      running--;
    });
  const all = [job(), job(), job()];
  await tick();
  assert.strictEqual(running, 2);
  gates.shift().resolve();
  const late = job();
  await tick();
  assert.strictEqual(running, 2);
  while (gates.length) {
    gates.shift().resolve();
    await tick();
  }
  await Promise.all([...all, late]);
  assert.strictEqual(peak, 2);
  assert.strictEqual(lim.active, 0);
});

test("aborting a queued job rejects it and frees its place", async () => {
  const lim = create(1);
  const d = deferred();
  const first = lim.run(null, () => d.p);
  const ctrl = new AbortController();
  const queued = lim.run(ctrl.signal, async () => "never");
  ctrl.abort();
  await assert.rejects(queued, { name: "AbortError" });
  assert.strictEqual(lim.queued, 0);
  d.resolve(1);
  assert.strictEqual(await first, 1);
  assert.strictEqual(lim.active, 0);
});

test("already-aborted signal rejects immediately instead of waiting forever", async () => {
  const lim = create(1);
  const d = deferred();
  lim.run(null, () => d.p);
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(
    lim.run(ctrl.signal, async () => 1),
    { name: "AbortError" },
  );
  d.resolve();
});

test("a failing job releases its slot", async () => {
  const lim = create(1);
  await assert.rejects(
    lim.run(null, async () => {
      throw new Error("x");
    }),
    /x/,
  );
  assert.strictEqual(await lim.run(null, async () => 2), 2);
  assert.strictEqual(lim.active, 0);
});
