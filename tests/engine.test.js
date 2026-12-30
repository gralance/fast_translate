// 翻译引擎链与设定迁移（纯函数）：node --test tests/engine.test.js
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

globalThis.self ??= globalThis;
require(path.join(__dirname, "../extension/lib/settings.js"));
require(path.join(__dirname, "../extension/lib/engine.js"));
const { chain, longLabel } = globalThis.FTEngine;
const { migrate } = globalThis.FTSettings;

const ids = (st) => chain({ localModel: "1.8b", openaiModel: "gpt-6-luna", ...st }).map((e) => e.id).join(">");

test("engine chain: fixed order local → OpenAI → Chrome, skipping what is unavailable", () => {
  // app up/down × key yes/no × Chrome translator yes/no
  const table = [
    [true, true, true, "local>openai>chrome"],
    [true, true, false, "local>openai"],
    [true, false, true, "local>chrome"],
    [true, false, false, "local"],
    [false, true, true, "openai>chrome"],
    [false, true, false, "openai"],
    [false, false, true, "chrome"],
    [false, false, false, ""],
  ];
  for (const [appUp, openaiKey, chromeAvailable, want] of table)
    assert.strictEqual(ids({ appUp, openaiKey, chromeAvailable }), want, JSON.stringify({ appUp, openaiKey, chromeAvailable }));
});

test("engine chain: local model 'off' or unknown is never used, even with the app up", () => {
  assert.strictEqual(ids({ localModel: "off", appUp: true, openaiKey: true }), "openai");
  assert.strictEqual(ids({ localModel: "llm", appUp: true }), "");
});

test("engine chain: labels and model files", () => {
  const [l7, oa, ch] = chain({ localModel: "7b", appUp: true, openaiKey: "sk-x", openaiModel: "gpt-6-luna", chromeAvailable: true });
  assert.deepStrictEqual([l7.label, l7.model], ["Hunyuan-MT 7B", "Hunyuan-MT-7B.Q4_K_M.gguf"]);
  assert.strictEqual(chain({ localModel: "1.8b", appUp: true })[0].model, "HY-MT1.5-1.8B-Q8_0.gguf");
  assert.strictEqual(oa.label, "OpenAI gpt-6-luna");
  assert.strictEqual(ch.label, "Chrome 內建");
  assert.deepStrictEqual([l7, oa, ch].map(longLabel), ["本地 Hunyuan-MT 7B", "OpenAI gpt-6-luna", "Chrome 內建翻譯"]);
});

test("settings migration: trEngine → localModel; removed provider settings are deleted", () => {
  assert.deepStrictEqual(migrate({ trEngine: "local-7b" }), { set: { localModel: "7b" }, remove: ["trEngine"] });
  assert.deepStrictEqual(migrate({ trEngine: "local-1.8b" }).set, { localModel: "1.8b" });
  assert.deepStrictEqual(migrate({ trEngine: "llm", biEngine: "local" }).set, { localModel: "1.8b" });
  assert.deepStrictEqual(migrate({}).set, { localModel: "1.8b" }); // fresh install
  const old = { provider: "claude", anthropicKey: "sk-ant", claudeModel: "x", googleKey: "AIza", voice: "en-US-Neural2-J", biEngine: "llm", trEngine: "llm", openaiKey: "sk-keep", ttsEngine: "google" };
  const m = migrate(old);
  assert.deepStrictEqual(m.remove.sort(), ["anthropicKey", "biEngine", "claudeModel", "googleKey", "provider", "trEngine", "voice"]);
  assert.deepStrictEqual(m.set, { localModel: "1.8b", ttsEngine: "auto" });
  assert.ok(!m.remove.includes("openaiKey"));
});

test("settings migration: already-migrated settings are left alone (idempotent)", () => {
  assert.deepStrictEqual(migrate({ localModel: "off", openaiKey: "sk", ttsEngine: "system" }), { set: {}, remove: [] });
});
