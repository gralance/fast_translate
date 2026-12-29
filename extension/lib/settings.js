// FTSettings：设定的预设值（background 与设定页共用，避免两份不同步）
(function (g) {
  if (g.FT_DEFAULTS) return;
  g.FT_DEFAULTS = Object.freeze({
    provider: "openai",          // openai | claude
    anthropicKey: "",
    claudeModel: "claude-haiku-5-5",
    googleKey: "",
    voice: "en-US-Neural2-J",
    level: "TOEFL iBT 100 分（词汇量约 8,000–10,000）",
    prefetchAudio: true,
    openaiKey: "",
    openaiModel: "gpt-6-luna",
    ttsEngine: "auto",           // auto | openai | google | system
    openaiTtsModel: "gpt-realtime-2.1-mini",
    openaiVoice: "marin",
    vocabThreshold: "8000",
    evalModel: "gpt-audio-1.5",
    biEngine: "local",           // 双语对照：local（Chrome 内建）| llm（大模型）
  });
})(typeof self !== "undefined" ? self : globalThis);
