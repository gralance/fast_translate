// lib/segment.js: caption events → sentences (pure; fixtures in tests/fixtures/captions)
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { segmentCaptions, eventsFromJson3, LIMITS } = require("../extension/lib/segment.js");

const FIX = path.join(__dirname, "fixtures/captions");
const events = (name) => eventsFromJson3(require(path.join(FIX, `${name}.json`)));
const squash = (s) => s.replace(/\s+/g, "");
const NOISE = /^[[(（［【♪].*[\])）］】♪]$/;

test("English output is identical to the 0.7 splitter (golden captured before the refactor)", () => {
  const golden = require(path.join(FIX, "en-golden.json"));
  for (const name of Object.keys(golden)) assert.deepStrictEqual(segmentCaptions(events(name), "en"), golden[name], name);
});

test("ja / ko / zh golden outputs", () => {
  const golden = require(path.join(FIX, "cjk-golden.json"));
  for (const name of Object.keys(golden)) assert.deepStrictEqual(segmentCaptions(events(name), name.slice(0, 2)), golden[name], name);
});

test("Japanese manual captions split at 。 even inside one caption line", () => {
  const out = segmentCaptions(events("ja-manual"), "ja").map((s) => s.text);
  assert.ok(out.includes("これは光合成と呼ばれています。"));
  assert.ok(out.includes("主に葉で起こります。"));
});

test("Japanese ASR (no punctuation) splits at pauses, no spaces at kana/kanji seams", () => {
  const out = segmentCaptions(events("ja-asr"), "ja").map((s) => s.text);
  assert.strictEqual(out[0], "皆さんこんにちは");
  assert.ok(out.every((t) => !/\s/.test(t)));
  assert.ok(out.includes("では最初のステップを詳しく見てみましょう"));
});

test("Korean keeps word spaces and splits after sentence-final endings", () => {
  const out = segmentCaptions(events("ko-asr"), "ko").map((s) => s.text);
  assert.strictEqual(out[0], "여러분 안녕하세요");
  assert.ok(out.includes("이것은 광합성이라고 부릅니다"));
});

test("mixed Japanese + Latin words: no space added at the seam", () => {
  const out = segmentCaptions(events("ja-mixed-asr"), "ja").map((s) => s.text);
  assert.ok(out.some((t) => t.includes("今日はYouTubeの")));
});

for (const [name, lang] of [["ja-manual", "ja"], ["ja-asr", "ja"], ["ja-mixed-asr", "ja"], ["ko-asr", "ko"], ["zh-manual", "zh"], ["en-asr", "en"], ["en-manual", "en"]]) {
  test(`invariants: ${name}`, () => {
    const ev = events(name);
    const out = segmentCaptions(ev, lang);
    // no text lost or duplicated (ignoring whitespace and [Music]-style noise)
    assert.strictEqual(squash(out.map((s) => s.text).join("")), squash(ev.filter((e) => !NOISE.test(e.text)).map((e) => e.text).join("")));
    for (let i = 0; i < out.length; i++) {
      assert.ok(out[i].startMs <= out[i].endMs, `start ≤ end at ${i}`);
      if (i) assert.ok(out[i - 1].startMs <= out[i].startMs, `monotonic start at ${i}`);
      if (lang !== "en") assert.ok(squash(out[i].text).length <= LIMITS.MAX_CHARS, `char cap at ${i}`);
    }
  });
}

test("edge cases: empty, single event, overlapping and unsorted times, entities, noise only", () => {
  assert.deepStrictEqual(segmentCaptions([], "ja"), []);
  assert.deepStrictEqual(segmentCaptions(null, "ja"), []);
  assert.deepStrictEqual(segmentCaptions([{ text: "こんにちは", startMs: 100, endMs: 900 }], "ja"), [{ text: "こんにちは", startMs: 100, endMs: 900 }]);
  const ov = segmentCaptions([{ text: "二番目", startMs: 500, endMs: 3000 }, { text: "一番目", startMs: 0, endMs: 2000 }], "ja");
  assert.strictEqual(ov.map((s) => s.text).join(""), "一番目二番目");
  assert.ok(ov.every((s, i) => s.startMs <= s.endMs && (!i || ov[i - 1].startMs <= s.startMs)));
  assert.strictEqual(segmentCaptions([{ text: "A &amp; B", startMs: 0, endMs: 500 }], "ko")[0].text, "A & B");
  assert.deepStrictEqual(segmentCaptions([{ text: "［音楽］", startMs: 0, endMs: 500, line: true }], "ja"), []);
});

test("a long unpunctuated run is capped (time and chars) without cutting inside Korean words", () => {
  const vocab = ["저는", "오늘", "학교에", "가서", "친구를", "만났습니다만"];
  const ev = Array.from({ length: 60 }, (_, i) => ({ text: vocab[i % 6], startMs: i * 300, endMs: i * 300 + 300 }));
  const out = segmentCaptions(ev, "ko");
  for (const s of out) {
    assert.ok(squash(s.text).length <= LIMITS.MAX_CHARS);
    for (const w of s.text.split(" ")) assert.ok(vocab.includes(w), `cut inside a word: ${w}`);
  }
});

// Shared CI runners are ~2–4× slower and noisy; keep a strict local budget, a looser one in CI.
const PERF_BUDGET_MS = process.env.CI ? 250 : 50;
test(`perf: 10k ASR events in < ${PERF_BUDGET_MS} ms`, () => {
  const ja = ["今日は", "植物が", "太陽の", "光から", "栄養を", "作ります"];
  const ev = Array.from({ length: 10000 }, (_, i) => {
    const t = i * 400 + Math.floor(i / 13) * 900; // a ~900 ms pause every 13 tokens
    return { text: ja[i % 6], startMs: t, endMs: t + 2000 };
  });
  segmentCaptions(ev.slice(0, 200), "ja"); // warm-up (Intl.Segmenter construction)
  const t0 = performance.now();
  const out = segmentCaptions(ev, "ja");
  const ms = performance.now() - t0;
  assert.ok(out.length > 100);
  assert.ok(ms < PERF_BUDGET_MS, `${ms.toFixed(1)} ms`);
});
