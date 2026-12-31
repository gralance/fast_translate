const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

globalThis.self ??= globalThis;
require(path.join(__dirname, "../extension/lib/settings.js"));
require(path.join(__dirname, "../extension/lib/engine.js"));
const { chain, longLabel } = globalThis.FTEngine;
const { migrate } = globalThis.FTSettings;

const ids = (st) =>
  chain({ localModel: "1.8b", openaiModel: "gpt-6-luna", ...st })
    .map((e) => e.id)
    .join(">");

test("engine chain: fixed order local → OpenAI → Chrome, skipping what is unavailable", () => {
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
    assert.strictEqual(
      ids({ appUp, openaiKey, chromeAvailable }),
      want,
      JSON.stringify({ appUp, openaiKey, chromeAvailable }),
    );
});

test("engine chain: local model 'off' or unknown is never used, even with the app up", () => {
  assert.strictEqual(ids({ localModel: "off", appUp: true, openaiKey: true }), "openai");
  assert.strictEqual(ids({ localModel: "llm", appUp: true }), "");
});

test("engine chain: labels and model files", () => {
  const [l7, oa, ch] = chain({
    localModel: "7b",
    appUp: true,
    openaiKey: "sk-x",
    openaiModel: "gpt-6-luna",
    chromeAvailable: true,
  });
  assert.deepStrictEqual([l7.label, l7.model], ["Hunyuan-MT 7B", "Hunyuan-MT-7B.Q4_K_M.gguf"]);
  assert.strictEqual(chain({ localModel: "1.8b", appUp: true })[0].model, "HY-MT1.5-1.8B-Q8_0.gguf");
  assert.strictEqual(oa.label, "OpenAI gpt-6-luna");
  assert.strictEqual(ch.label, "Chrome 內建");
  assert.deepStrictEqual([l7, oa, ch].map(longLabel), [
    "本地 Hunyuan-MT 7B",
    "OpenAI gpt-6-luna",
    "Chrome 內建翻譯",
  ]);
});

test("settings migration: trEngine → localModel; removed provider settings are deleted", () => {
  assert.deepStrictEqual(migrate({ trEngine: "local-7b" }), {
    set: { localModel: "7b" },
    remove: ["trEngine"],
  });
  assert.deepStrictEqual(migrate({ trEngine: "local-1.8b" }).set, { localModel: "1.8b" });
  assert.deepStrictEqual(migrate({ trEngine: "llm", biEngine: "local" }).set, { localModel: "1.8b" });
  assert.deepStrictEqual(migrate({}).set, { localModel: "1.8b" });
  const old = {
    provider: "claude",
    anthropicKey: "sk-ant",
    claudeModel: "x",
    googleKey: "AIza",
    voice: "en-US-Neural2-J",
    biEngine: "llm",
    trEngine: "llm",
    openaiKey: "sk-keep",
    ttsEngine: "google",
  };
  const m = migrate(old);
  assert.deepStrictEqual(m.remove.sort(), [
    "anthropicKey",
    "biEngine",
    "claudeModel",
    "googleKey",
    "provider",
    "trEngine",
    "voice",
  ]);
  assert.deepStrictEqual(m.set, { localModel: "1.8b", ttsEngine: "auto" });
  assert.ok(!m.remove.includes("openaiKey"));
});

test("settings migration: already-migrated settings are left alone (idempotent)", () => {
  assert.deepStrictEqual(migrate({ localModel: "off", openaiKey: "sk", ttsEngine: "system" }), {
    set: {},
    remove: [],
  });
});

test("Chrome built-in plan: ready target first (zh-Hant > zh-TW > zh > zh-Hans), downloads only with a user gesture", () => {
  const { builtinPlan, isSimplifiedTarget } = globalThis.FTEngine;
  const p = (avail, g) => {
    const r = builtinPlan(avail, g);
    return `${r.target}:${r.action}`;
  };
  assert.strictEqual(p({ "zh-Hant": "available", zh: "available" }, false), "zh-Hant:use");
  assert.strictEqual(p({ "zh-Hant": "unavailable", "zh-TW": "available" }, false), "zh-TW:use");
  assert.strictEqual(p({ "zh-Hant": "unavailable", zh: "available" }, false), "zh:use");
  assert.strictEqual(p({ "zh-Hant": "downloadable", zh: "available" }, false), "zh:use");
  assert.strictEqual(p({ "zh-Hant": "downloadable", zh: "unavailable" }, false), "zh-Hant:need-gesture");
  assert.strictEqual(p({ "zh-Hant": "downloadable" }, true), "zh-Hant:download");
  assert.strictEqual(p({ "zh-Hant": "downloading" }, false), "zh-Hant:need-gesture");
  assert.strictEqual(p({ "zh-Hans": "downloadable" }, true), "zh-Hans:download");
  assert.strictEqual(
    p(
      { "zh-Hant": "unavailable", zh: "unavailable", "zh-TW": "unavailable", "zh-Hans": "unavailable" },
      true,
    ),
    "null:none",
  );
  assert.deepStrictEqual(["zh-Hant", "zh-TW", "zh", "zh-Hans"].map(isSimplifiedTarget), [
    false,
    false,
    true,
    true,
  ]);
});

test("engine chain: custom endpoint sits between local and OpenAI, labelled with its model", () => {
  assert.strictEqual(
    ids({ appUp: true, customModel: "qwen2.5:7b", openaiKey: true, chromeAvailable: true }),
    "local>custom>openai>chrome",
  );
  assert.strictEqual(ids({ appUp: false, customModel: "qwen2.5:7b", openaiKey: false }), "custom");
  assert.strictEqual(ids({ appUp: false, customModel: "", openaiKey: true }), "openai");
  const c = chain({ customModel: "llama3.1:8b" })[0];
  assert.deepStrictEqual(
    [c.id, c.label, c.model, longLabel(c)],
    ["custom", "llama3.1:8b", "llama3.1:8b", "自訂端點 llama3.1:8b"],
  );
});
