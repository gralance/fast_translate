const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

globalThis.self ??= globalThis;
require(path.join(__dirname, "../extension/lib/util.js"));
require(path.join(__dirname, "../extension/card-view.js"));
const { cardHtml, CSS } = globalThis.FTCardView;

const card = (over = {}) => ({
  sec: { tr: "done", ipa: "done", link: "done", vocab: "done" },
  rate: 1,
  status: "120 ms",
  translation: "你好，世界。",
  trEngine: "HY-MT 1.8B",
  ipa: { standard: "həˈloʊ wɝld", linked: "həˈloʊ‿wɝld" },
  linking: [{ span: "hello world", ipa: "həˈloʊ‿wɝld", rule: "连读", note: "n" }],
  words: [],
  timeline: [],
  linkOpen: true,
  vocabOpen: true,
  showWeak: true,
  ...over,
});

test("card shows translation with engine tag and linked IPA", () => {
  const html = cardHtml(card());
  assert.match(html, /你好，世界。 <span class="tag eng">HY-MT 1\.8B<\/span>/);
  assert.match(html, /连读：\/həˈloʊ‿wɝld\//);
  assert.match(html, /class="lk" data-i="0">①/);
});

test("loading sections show placeholders", () => {
  const html = cardHtml(card({ sec: { tr: "loading", ipa: "loading", link: "loading", vocab: "loading" } }));
  assert.match(html, /翻译中…/);
  assert.match(html, /音标…/);
  assert.match(html, /连音分析…/);
  assert.match(html, /查词典、依语境挑选释义…/);
});

test("user text is escaped", () => {
  const html = cardHtml(card({ translation: "<img src=x onerror=alert(1)>", error: "<b>x</b>" }));
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x/);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
});

test("recording state and score render", () => {
  assert.match(cardHtml(card({ rec: "recording" })), /录音中…/);
  const html = cardHtml(card({ score: { overall: 90, scores: { accuracy: 50 }, summary: "ok" } }));
  assert.match(html, /<span class="big good">90<\/span>/);
  assert.match(html, /<b class="bad">50<\/b>/);
});

test("css includes the card and dot styles", () => {
  assert.match(CSS, /\.card\{position:fixed/);
  assert.match(CSS, /\.dot\{position:fixed/);
});
