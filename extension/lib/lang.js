(function (g) {
  if (g.FTLang) return;

  const count = (s, re) => (s.match(re) || []).length;
  const KANA = /[\u3040-\u30ff\u31f0-\u31ff]/g;
  const HANGUL = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/g;
  const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
  const LATIN = /[A-Za-z\u00c0-\u024f]/g;
  const CYRILLIC = /[\u0400-\u04ff]/g;

  const STOP = {
    en: "the and of to is are was were that this with for not you have be it on as at by from".split(" "),
    es: "el la los las de del que y en un una es por con para no se su al lo como más pero sus le ya o este sí porque esta entre cuando muy sin sobre también".split(
      " ",
    ),
    fr: "le la les de des du et est un une que qui dans pour pas sur au avec ce il elle nous vous sont ne se plus par".split(
      " ",
    ),
    de: "der die das und ist nicht ein eine zu den mit sich des auf für im dem auch es wir ich sie von".split(
      " ",
    ),
    pt: "o a os as de do da dos das que e em um uma é não para com por se mais como na no ao".split(" "),
    it: "il lo la gli le di che e è un una per non con del della nel sono si da al più ma".split(" "),
  };
  const STOPSETS = Object.fromEntries(Object.entries(STOP).map(([k, v]) => [k, new Set(v)]));
  const HINTS = { es: /[ñ¿¡]/i, de: /[ß]/i, pt: /[ãõ]/i, fr: /[œ]/i };

  /**
   * Guesses a Latin-script language from stop words and accents.
   * @param {string} text
   * @returns {string} language code, "en" by default
   */
  function latinGuess(text) {
    const words = text.toLowerCase().match(/[a-z\u00c0-\u024f']+/g) || [];
    const score = Object.fromEntries(Object.keys(STOP).map((k) => [k, 0]));
    for (const w of words) for (const k in STOPSETS) if (STOPSETS[k].has(w)) score[k]++;
    for (const k in HINTS) if (HINTS[k].test(text)) score[k] += 2;
    let best = "en";
    for (const k in score) if (score[k] > score[best]) best = k;
    return best;
  }

  /**
   * Tells whether text is mostly Chinese characters.
   * @param {string} text
   * @returns {boolean}
   */
  function isMostlyChinese(text) {
    const s = String(text || "");
    const han = count(s, HAN),
      kana = count(s, KANA),
      hangul = count(s, HANGUL),
      latin = count(s, LATIN);
    if (!han || kana >= 2 || hangul) return false;
    return han >= (latin + count(s, CYRILLIC)) * 0.5 || han >= 20;
  }

  /**
   * Fast script-based language guess.
   * @param {string} text
   * @returns {string} language code or "auto"
   */
  function guess(text) {
    const s = String(text || "");
    const kana = count(s, KANA),
      hangul = count(s, HANGUL),
      han = count(s, HAN),
      latin = count(s, LATIN),
      cyr = count(s, CYRILLIC);
    if (kana >= 2 && kana + han >= latin * 0.3) return "ja";
    if (hangul >= 2 && hangul >= latin * 0.3) return "ko";
    if (isMostlyChinese(s)) return "zh";
    if (cyr > latin) return "ru";
    if (latin >= 2) return latinGuess(s);
    return "auto";
  }

  const decisive = (l) => l === "ja" || l === "ko" || l === "zh";

  let detectorP = null;
  function getDetector() {
    if (detectorP) return detectorP;
    detectorP = (async () => {
      if (typeof g.LanguageDetector === "undefined") return null;
      const a = await g.LanguageDetector.availability();
      if (a !== "available") return null;
      return Promise.race([g.LanguageDetector.create(), new Promise((r) => setTimeout(() => r(null), 2000))]);
    })().catch((e) => {
      console.warn("[ft:lang] LanguageDetector unavailable", e);
      return null;
    });
    return detectorP;
  }

  /** Starts downloading Chrome's LanguageDetector during a user gesture. */
  async function prepareDetector() {
    if (typeof g.LanguageDetector === "undefined" || !g.navigator?.userActivation?.isActive) return;
    const a = await g.LanguageDetector.availability().catch(() => "unavailable");
    if (a !== "downloadable" && a !== "downloading") return;
    detectorP = g.LanguageDetector.create().catch((e) => {
      console.warn("[ft:lang] LanguageDetector download failed", e);
      detectorP = null;
      return null;
    });
  }

  /**
   * Detects the language, using Chrome's LanguageDetector when the quick guess is unsure.
   * @param {string} text
   * @returns {Promise<string>}
   */
  async function detect(text) {
    const h = guess(text);
    if (decisive(h)) return h;
    const d = await getDetector();
    if (d) {
      try {
        const top = (await d.detect(String(text).slice(0, 1000)))?.[0];
        if (top && top.detectedLanguage && top.detectedLanguage !== "und" && top.confidence >= 0.5)
          return top.detectedLanguage.split("-")[0];
      } catch {}
    }
    return h;
  }

  const NAMES = {
    en: "English",
    ja: "Japanese",
    ko: "Korean",
    es: "Spanish",
    fr: "French",
    de: "German",
    pt: "Portuguese",
    it: "Italian",
    ru: "Russian",
    zh: "Chinese",
  };
  /**
   * English name of a language code.
   * @param {string} l
   * @returns {string}
   */
  const langName = (l) => NAMES[l] || "";

  g.FTLang = { guess, detect, isMostlyChinese, latinGuess, langName, prepareDetector };
})(typeof self !== "undefined" ? self : globalThis);
