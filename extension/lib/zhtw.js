// @ts-check
(function (g) {
  if (g.FTZh) return;
  const HAS_HAN = /[\u3400-\u9fff]/;

  let converter = null;
  function getConverter() {
    // @ts-ignore -- OpenCC is the UMD global from lib/vendor/opencc-cn2t.js
    converter ??= g.OpenCC.Converter({ from: "cn", to: "twp" });
    return converter;
  }

  /**
   * Converts Chinese text to Taiwan Traditional usage (OpenCC s2twp).
   * @param {string} text
   * @returns {string}
   */
  function toTaiwan(text) {
    if (typeof text !== "string" || !HAS_HAN.test(text)) return text;
    return getConverter()(text).replace(/臺/g, "台");
  }

  /**
   * Applies toTaiwan to every string inside a value.
   * @param {*} value
   * @returns {*}
   */
  function toTaiwanDeep(value) {
    if (typeof value === "string") return toTaiwan(value);
    if (Array.isArray(value)) return value.map(toTaiwanDeep);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toTaiwanDeep(v)]));
    return value;
  }

  /**
   * Applies toTaiwanDeep unless the user turned it off.
   * @param {*} value
   * @param {object} settings
   * @returns {*}
   */
  const localizeZh = (value, settings) => (settings?.zhTaiwanize === false ? value : toTaiwanDeep(value));

  g.FTZh = Object.freeze({ toTaiwan, toTaiwanDeep, localizeZh });
})(typeof self !== "undefined" ? self : globalThis);
