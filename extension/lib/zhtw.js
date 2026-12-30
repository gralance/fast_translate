// @ts-check
// FTZh：把所有中文输出转成台湾正体用语（OpenCC s2twp：简→繁 + 台湾惯用词，例如 软件→軟體、视频→影片）
// 只在 background 载入（字典约 1.1 MB，不放进每个网页的 content script）；content 端经讯息 "zh-tw" 转换。
// 依赖：lib/vendor/opencc-cn2t.js（opencc-js，MIT；字典 Apache-2.0）须先载入，提供全域 OpenCC。
(function (g) {
  if (g.FTZh) return;
  const HAS_HAN = /[\u3400-\u9fff]/;

  /** @type {((s: string) => string) | null} */
  let converter = null;
  /** 第一次用到才建字典树（约 40–50 ms），之后每段 < 0.1 ms */
  function getConverter() {
    // @ts-ignore -- OpenCC is the UMD global from lib/vendor/opencc-cn2t.js
    converter ??= g.OpenCC.Converter({ from: "cn", to: "twp" });
    return /** @type {(s: string) => string} */ (converter);
  }

  /**
   * 简体或非台湾用语的中文 → 台湾正体用语。非字串、没有汉字的字串原样回传。
   * s2twp 会把「台」改成「臺」（TWVariants），但台湾日常多写「台」，所以改回来。
   * @template T
   * @param {T} text
   * @returns {T}
   */
  function toTaiwan(text) {
    if (typeof text !== "string" || !HAS_HAN.test(text)) return text;
    return /** @type {T} */ (/** @type {unknown} */ (getConverter()(text).replace(/臺/g, "台")));
  }

  /**
   * 递回转换物件 / 阵列里的所有字串（区块资料：译文、生词义项…）；不修改原物件（缓存里存的是原文）。
   * @param {unknown} value
   * @returns {any}
   */
  function toTaiwanDeep(value) {
    if (typeof value === "string") return toTaiwan(value);
    if (Array.isArray(value)) return value.map(toTaiwanDeep);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toTaiwanDeep(v)]));
    return value;
  }

  /**
   * 唯一的出口：所有要给使用者看的中文都经过这里；设定关闭时原样回传。
   * @param {unknown} value
   * @param {{ zhTaiwanize?: boolean }} settings
   */
  const localizeZh = (value, settings) => (settings?.zhTaiwanize === false ? value : toTaiwanDeep(value));

  g.FTZh = Object.freeze({ toTaiwan, toTaiwanDeep, localizeZh });
})(typeof self !== "undefined" ? self : globalThis);
