const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
globalThis.self ??= globalThis;
require(path.join(__dirname, "../extension/lib/enrich.js"));
const E = globalThis.FTEnrich;

test("splitSenses splits on full-width semicolons and escaped newlines", () => {
  assert.deepStrictEqual(E.splitSenses("n. 樣品；v. 取樣"), ["n. 樣品", "v. 取樣"]);
  assert.deepStrictEqual(E.splitSenses("a\\nb"), ["a", "b"]);
  assert.deepStrictEqual(E.splitSenses(""), []);
});

test("vocabFromLocal caps the word count and defaults to the first sense", () => {
  const words = Array.from({ length: 12 }, (_, i) => ({ word: "w" + i, lemma: "w" + i, meaning: "a；b" }));
  const v = E.vocabFromLocal(words);
  assert.strictEqual(v.length, E.MAX_WORDS);
  assert.strictEqual(v[0].meaning, "a");
  assert.strictEqual(E.needsPick(v[0]), true);
});

test("applyPicks: index, numeric string, custom gloss, out of range", () => {
  const w = [
    { senses: ["a", "b"], meaning: "a", pick: 0 },
    { senses: ["x", "y"], meaning: "x", pick: 0 },
    { senses: ["p", "q"], meaning: "p", pick: 0 },
  ];
  const out = E.applyPicks(w, { 1: 2, 2: "自訂", 3: 9 });
  assert.strictEqual(out[0].meaning, "b");
  assert.strictEqual(out[1].meaning, "自訂");
  assert.strictEqual(out[1].custom, true);
  assert.strictEqual(out[2].meaning, "p");
  assert.strictEqual(E.applyPicks(w, { 1: "2" })[0].meaning, "b");
});

test("parseLinking keeps only spans present in the text and restores original case", () => {
  const items = E.parseLinking(
    {
      k: [
        { s: "turns out", i: "tɝnzaʊt", r: "連讀", n: "x" },
        { s: "not here", i: "" },
      ],
    },
    "It Turns out fine",
  );
  assert.deepStrictEqual(
    items.map((x) => x.span),
    ["Turns out"],
  );
  assert.deepStrictEqual(E.parseLinking(null, "x"), []);
});

test("mergeLinking: LLM overrides the same span and adds new ones", () => {
  const rules = [
    { span: "turns out", rule: "連讀" },
    { span: "out that", rule: "閃音" },
  ];
  const m = E.mergeLinking(rules, [
    { span: "Out that", rule: "閃音+" },
    { span: "in linear", rule: "連讀" },
  ]);
  assert.deepStrictEqual(
    m.map((x) => x.rule),
    ["連讀", "閃音+", "連讀"],
  );
  assert.strictEqual(m[1].ai, true);
});

test("fillOovIpa replaces only mapped words", () => {
  assert.strictEqual(E.fillOovIpa("ðə kubectl ˈtul", { kubectl: "/ˈkubˌkʌtəl/" }), "ðə ˈkubˌkʌtəl ˈtul");
});

test("cleanTranslation strips quotes", () => {
  assert.strictEqual(E.cleanTranslation(" 「你好」 "), "你好");
});

test("trSystem: English prompt unchanged; other languages name the source", () => {
  const { trSystem, TR_SYSTEM, maxTokensFor } = globalThis.FTEnrich;
  assert.strictEqual(trSystem("en"), TR_SYSTEM);
  assert.match(trSystem("ja", "Japanese"), /source language: Japanese/);
  assert.match(trSystem("ja", "Japanese"), /Traditional Chinese/);
  assert.ok(maxTokensFor("吾輩は猫である。名前はまだ無い。") > 50);
  assert.strictEqual(maxTokensFor("one two three"), 52);
});
