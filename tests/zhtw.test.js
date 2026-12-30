// FTZh: s2twp conversion (expected values are what OpenCC s2twp actually produces, plus our 臺→台 rule)
const test = require("node:test");
const assert = require("node:assert");
globalThis.OpenCC = require("../extension/lib/vendor/opencc-cn2t.js");
require("../extension/lib/zhtw.js");
const { toTaiwan, toTaiwanDeep, localizeZh } = globalThis.FTZh;

test("Simplified / mainland terms → Taiwan phrasing", () => {
  const cases = { 软件: "軟體", 视频: "影片", 信息: "資訊", 默认: "預設", 数据库: "資料庫", 函数库: "函式庫",
    程序员用鼠标打开网络上的视频: "程式設計師用滑鼠開啟網路上的影片", "軟件 視頻 信息": "軟體 影片 資訊" };
  for (const [src, want] of Object.entries(cases)) assert.strictEqual(toTaiwan(src), want, src);
});

test("already-Taiwanese text is unchanged (台 kept as 台)", () => {
  for (const s of ["這是一段已經是台灣用語的文字，預設值與資訊。", "我們的軟體很好用", "台北的天氣很好。"]) assert.strictEqual(toTaiwan(s), s);
});

test("non-Chinese and non-string values pass through", () => {
  assert.strictEqual(toTaiwan("hello world /ˈhɛloʊ/"), "hello world /ˈhɛloʊ/");
  assert.strictEqual(toTaiwan(""), "");
  assert.strictEqual(toTaiwan(null), null);
  assert.strictEqual(toTaiwan(3), 3);
});

test("deep conversion does not mutate the cached original", () => {
  const data = { text: "视频", words: [{ w: "video", senses: ["视频", "录像"] }], n: 1 };
  const out = toTaiwanDeep(data);
  assert.deepStrictEqual(out, { text: "影片", words: [{ w: "video", senses: ["影片", "錄影"] }], n: 1 });
  assert.strictEqual(data.text, "视频");
});

test("setting off → unchanged", () => {
  assert.strictEqual(localizeZh("视频", { zhTaiwanize: false }), "视频");
  assert.strictEqual(localizeZh("视频", { zhTaiwanize: true }), "影片");
});

test("perf: a paragraph converts in well under 1 ms", () => {
  const p = "科学家认为这些鸟类的迁徙模式受到地球磁场细微变化以及太阳位置的影响。如果你想改善发音，每天早上录下自己朗读一小段文字。";
  toTaiwan(p);
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) toTaiwan(p + i);
  assert.ok((performance.now() - t0) / 200 < 1);
});
