const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

globalThis.self ??= globalThis;
require(path.join(__dirname, "../extension/card-state.js"));
const S = globalThis.FTCardState;

test("new card starts with every section loading", () => {
  const me = S.newCardState("hello");
  assert.deepStrictEqual(me.sec, { tr: "loading", ipa: "loading", link: "loading", vocab: "loading" });
  assert.strictEqual(S.allSectionsDone(me), false);
});

test("applySection fills data and marks the section done", () => {
  const me = S.newCardState("hello");
  S.applySection(me, "tr", { text: "你好", engine: "HY-MT" });
  S.applySection(me, "ipa", { linked: "x" });
  S.applySection(me, "link", {});
  S.applySection(me, "vocab", { words: [{ word: "a" }] });
  assert.strictEqual(me.translation, "你好");
  assert.strictEqual(me.trEngine, "HY-MT");
  assert.deepStrictEqual(me.linking, []);
  assert.strictEqual(me.words.length, 1);
  assert.strictEqual(S.allSectionsDone(me), true);
});

test("recording states count as busy", () => {
  for (const rec of ["recording", "starting", "scoring"]) assert.ok(S.isRecBusy({ rec }));
  assert.ok(!S.isRecBusy({ rec: null }));
});

test("speaking status names the engine and the fallback", () => {
  assert.strictEqual(S.speakingStatus({ engine: "openai" }), "语音：openai");
  assert.strictEqual(S.speakingStatus({ engine: "system" }), "系统语音");
  assert.strictEqual(S.speakingStatus({ engine: "system", warn: "x" }), "云端语音失败，改用系统语音");
});

test("diagnosis text summarizes background state", () => {
  const me = S.newCardState("x");
  assert.match(S.diagnosisText(null, me), /背景程式没有回应，卡片收到 0/);
  const d = { version: "1.0", upSec: 5, dict: true, inflight: 1, port: { posted: 3, failed: 0 } };
  assert.match(S.diagnosisText(d, me), /背景 v1\.0，已运行 5s，词典已载入，进行中 1，最后请求 无/);
});
