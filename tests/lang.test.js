// 来源语言侦测 + 整页对照筛选（任何非中文语言都翻）
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

globalThis.self ??= globalThis;
require(path.join(__dirname, "../extension/lib/lang.js"));
require(path.join(__dirname, "../extension/lib/bitrans.js"));
require(path.join(__dirname, "../extension/lib/biqueue.js"));
const { guess, detect, isMostlyChinese } = globalThis.FTLang;
const { shouldTranslate } = globalThis.FTBiQueue;

const JA = "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。";
const ES = "El niño fue a la escuela por la mañana y no volvió hasta la noche.";
const EN = "When the old lighthouse keeper finally retired, the villagers gathered at the harbor.";
const ZH = "這是一段已經是中文的句子，不用翻譯。";
const KO = "안녕하세요, 오늘 날씨가 정말 좋네요.";

test("guess: kana → ja, hangul → ko, Han-only → zh, Latin by function words", () => {
  assert.strictEqual(guess(JA), "ja");
  assert.strictEqual(guess(KO), "ko");
  assert.strictEqual(guess(ZH), "zh");
  assert.strictEqual(guess(ES), "es");
  assert.strictEqual(guess(EN), "en");
  assert.strictEqual(guess("lighthouse keeper"), "en"); // short English selection stays English
  assert.strictEqual(guess("I have a dog and no cat"), "en");
  assert.strictEqual(guess("¿Dónde está la biblioteca?"), "es");
  assert.strictEqual(guess("12,345"), "auto");
});

test("Japanese with mostly kanji is not mistaken for Chinese", () => {
  assert.strictEqual(guess("東京都庁は新宿区にある。"), "ja");
  assert.ok(!isMostlyChinese("東京都庁は新宿区にある。"));
  assert.ok(isMostlyChinese(ZH));
  assert.ok(isMostlyChinese("我們用 React 寫前端，用 Node 寫後端。"));
});

test("detect without LanguageDetector falls back to the heuristic", async () => {
  assert.strictEqual(await detect(JA), "ja");
  assert.strictEqual(await detect(ES), "es");
});

test("shouldTranslate: any non-Chinese language, junk rules kept", () => {
  assert.ok(shouldTranslate(JA));
  assert.ok(shouldTranslate(ES));
  assert.ok(shouldTranslate(KO));
  assert.ok(shouldTranslate(EN));
  assert.ok(shouldTranslate("Привет, как дела?"));
  assert.ok(!shouldTranslate(ZH));
  assert.ok(!shouldTranslate("ホーム")); // < 4 chars
  assert.ok(!shouldTranslate("12,345 / 67.8"));
  assert.ok(!shouldTranslate("Home"));
});

test("needsTranslation (PDF) accepts Japanese/Spanish, rejects Chinese", () => {
  const { needsTranslation } = globalThis.FTBi;
  assert.ok(needsTranslation(JA) && needsTranslation(ES) && needsTranslation(EN));
  assert.ok(!needsTranslation(ZH) && !needsTranslation("12 34"));
});
