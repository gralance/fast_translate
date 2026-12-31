(function (g) {
  if (g.FT_DEFAULTS) return;
  g.FT_DEFAULTS = Object.freeze({
    localModel: "1.8b",
    customBaseUrl: "",
    customModel: "",
    customKey: "",
    openaiKey: "",
    openaiModel: "gpt-6-luna",
    level: "TOEFL iBT 100 分（词汇量约 8,000–10,000）",
    prefetchAudio: true,
    ttsEngine: "auto",
    openaiTtsModel: "gpt-realtime-2.1-mini",
    openaiVoice: "marin",
    vocabThreshold: "8000",
    evalModel: "gpt-audio-1.5",
    ytFontAdj: "-8",
    linkEngine: "llm",
    senseEngine: "pick",
    vocabOpen: true,
    linkOpen: true,
    zhTaiwanize: true,
    showWeak: true,
    pageFab: true,
    pageFabY: 96,
    debugMode: false,
    prefetchEnrich: true,
  });

  const REMOVED = Object.freeze([
    "provider",
    "anthropicKey",
    "claudeModel",
    "googleKey",
    "voice",
    "biEngine",
    "trEngine",
  ]);

  /**
   * Computes the settings fixes needed for values saved by older versions.
   * @param {object} stored
   * @returns {{set: object, remove: string[]}}
   */
  function migrate(stored) {
    const set = {};
    if (stored.localModel == null) set.localModel = stored.trEngine === "local-7b" ? "7b" : "1.8b";
    if (stored.ttsEngine === "google") set.ttsEngine = "auto";
    return { set, remove: REMOVED.filter((k) => k in stored) };
  }

  g.FTSettings = Object.freeze({ REMOVED, migrate });
})(typeof self !== "undefined" ? self : globalThis);
