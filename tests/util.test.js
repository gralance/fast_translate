// 纯函数单元测试（不需要 Chrome）：node --test tests/util.test.js
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

globalThis.self ??= globalThis; // lib 檔以 self 挂全域
require(path.join(__dirname, "../extension/lib/util.js"));
require(path.join(__dirname, "../extension/lib/settings.js"));
// bitrans 只在呼叫 translate 时才碰 chrome.*；needsTranslation 是纯函数
require(path.join(__dirname, "../extension/lib/lang.js"));
require(path.join(__dirname, "../extension/lib/bitrans.js"));
const { escapeHtml, bytesToBase64, LRU, splitLines, parseJsonLine, extractJsonObject } = globalThis.FTUtil;

test("escapeHtml escapes all HTML-significant characters", () => {
  assert.strictEqual(escapeHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  assert.strictEqual(escapeHtml(null), "");
  assert.strictEqual(escapeHtml(42), "42");
});

test("bytesToBase64 matches Buffer for large inputs (chunked)", () => {
  const bytes = new Uint8Array(100000).map((_, i) => (i * 31) & 0xff);
  assert.strictEqual(bytesToBase64(bytes), Buffer.from(bytes).toString("base64"));
});

test("LRU evicts least recently used", () => {
  const c = new LRU(2);
  c.set("a", 1); c.set("b", 2);
  c.get("a");          // a 变成最近使用
  c.set("c", 3);       // 应淘汰 b
  assert.strictEqual(c.get("b"), undefined);
  assert.strictEqual(c.get("a"), 1);
  assert.strictEqual(c.get("c"), 3);
  c.delete("a");
  assert.strictEqual(c.get("a"), undefined);
});

test("splitLines reassembles lines across chunk boundaries", async () => {
  async function* chunks() { yield '{"a":'; yield '1}\n{"b"'; yield ':2}\nlast'; }
  const out = [];
  for await (const l of splitLines(chunks())) out.push(l);
  assert.deepStrictEqual(out, ['{"a":1}', '{"b":2}', "last"]);
});

test("parseJsonLine ignores non-JSON noise", () => {
  assert.deepStrictEqual(parseJsonLine('  {"type":"ipa"} '), { type: "ipa" });
  assert.strictEqual(parseJsonLine("```json"), null);
  assert.strictEqual(parseJsonLine("{broken"), null);
});

test("extractJsonObject finds the object inside chatter", () => {
  assert.deepStrictEqual(extractJsonObject('Sure! {"t":["你好"]} done'), { t: ["你好"] });
  assert.strictEqual(extractJsonObject("no json here"), null);
  assert.strictEqual(extractJsonObject(undefined), null);
});

test("FT_DEFAULTS: local HY-MT 1.8B first, no removed provider settings", () => {
  const d = globalThis.FT_DEFAULTS;
  assert.strictEqual(d.localModel, "1.8b");
  for (const k of globalThis.FTSettings.REMOVED) assert.ok(!(k in d), k);
  assert.ok(Object.isFrozen(d));
});

test("FTBi.needsTranslation", () => {
  const { needsTranslation } = globalThis.FTBi;
  assert.ok(needsTranslation("This is an English sentence."));
  assert.ok(!needsTranslation("这是一段中文句子，没有英文"));
  assert.ok(!needsTranslation("12 34"));
});

test("organizeLinking: dedupes pairs and weak forms, groups weak forms separately", () => {
  const items = [
    { span: "the", rule: "弱读" }, { span: "picked it", rule: "连读" }, { span: "of", rule: "弱读" },
    { span: "The", rule: "弱读" }, { span: "picked  it", rule: "连读" }, { span: "picked it", rule: "闪音" }, { span: "to", rule: "弱读" },
  ];
  const { FTUtil } = globalThis;
  const { main, weak } = FTUtil.organizeLinking(items);
  assert.deepEqual(main.map((x) => `${x.item.span}|${x.item.rule}`), ["picked it|连读", "picked it|闪音"]);
  assert.deepEqual(weak.map((x) => x.item.span), ["the", "of", "to"]);
  assert.deepEqual(weak.map((x) => x.i), [0, 2, 6]); // original indices kept for playback
  assert.equal(FTUtil.organizeLinking(items, { showWeak: false }).weak.length, 0);
  assert.deepEqual(FTUtil.organizeLinking(undefined), { main: [], weak: [] });
});

test("redactSecrets never leaks the API key anywhere in a debug report", () => {
  const key = "sk-proj-ABCDEFGHIJKLMNOP1234567890";
  const report = {
    settings: { openaiKey: key, openaiModel: "gpt-x", emptyKey: "" },
    errors: [{ message: `401 Incorrect API key provided: ${key}` }],
    traces: [{ steps: [{ reason: "auth Bearer " + key }, { note: "other sk-otherSecret123456" }] }],
    card: { text: "hello", n: 3, ok: true, nil: null },
  };
  const out = globalThis.FTUtil.redactSecrets(report, [key]);
  const json = JSON.stringify(out);
  assert.ok(!json.includes(key), json);
  assert.ok(!json.includes("otherSecret123456"));
  assert.strictEqual(out.settings.openaiKey, `set (${key.length} chars)`);
  assert.strictEqual(out.settings.emptyKey, "");
  assert.strictEqual(out.settings.openaiModel, "gpt-x");
  assert.deepStrictEqual(out.card, report.card);
  assert.strictEqual(report.settings.openaiKey, key, "input not mutated");
});

test("redactSecrets also masks the custom endpoint key (non-sk format) everywhere", () => {
  const key = "gsk_customGroqStyleKey987654321";
  const report = { settings: { customKey: key, customBaseUrl: "http://localhost:11434/v1" }, errors: [{ message: `401 bad key ${key}` }], traces: [{ steps: [{ step: "x " + key }] }] };
  const out = globalThis.FTUtil.redactSecrets(report, [key]);
  assert.ok(!JSON.stringify(out).includes(key));
  assert.strictEqual(out.settings.customKey, `set (${key.length} chars)`);
  assert.strictEqual(out.settings.customBaseUrl, "http://localhost:11434/v1");
});
