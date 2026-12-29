// 本地词典音标：ARPAbet → IPA、查词、变化形规则（node --test tests/）
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

globalThis.self ??= globalThis;
require(path.join(__dirname, "../extension/lib/phon.js"));
const { FTPhon } = globalThis;
const DATA = path.join(__dirname, "../extension/data");

test.before(async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (f) => ({ json: async () => JSON.parse(fs.readFileSync(f, "utf8")) });
  try { await FTPhon.load(path.join(DATA, "dict.json"), path.join(DATA, "cmu-extra.json")); } finally { globalThis.fetch = realFetch; }
});

test("arpaToIpa: stress, schwa, r-colored vowels", () => {
  assert.strictEqual(FTPhon.arpaToIpa("W AO1 T ER0"), "ˈwɔtɚ");
  assert.strictEqual(FTPhon.arpaToIpa("AH0 B AW1 T"), "əˈbaʊt");
  assert.strictEqual(FTPhon.arpaToIpa("K AE1 T"), "kæt");
});

test("lookup: case-insensitive, curly apostrophe, names from full CMUdict", () => {
  assert.ok(FTPhon.lookup("Water").ipa.startsWith("ˈwɔ"));
  assert.ok(FTPhon.lookup("Britain").ipa);
  assert.ok(FTPhon.lookup("North").ipa);
  assert.strictEqual(FTPhon.lookup("don’t").ipa, FTPhon.lookup("don't").ipa);
});

test("OOV words are reported; possessives/inflections resolve", () => {
  assert.deepStrictEqual(FTPhon.analyze("blorft").oov, ["blorft"]);
  assert.deepStrictEqual(FTPhon.analyze("the organism's activities").oov, []);
  assert.deepStrictEqual(FTPhon.analyze("the zorbs").oov, ["zorbs"]);
});

test("analyze: ordinary lecture text has no OOV and finds linking", () => {
  const r = FTPhon.analyze("It turns out that the algorithm runs in linear time.");
  assert.deepStrictEqual(r.oov, []);
  assert.ok(r.linking.some((l) => /turns out/i.test(l.span)));
});
