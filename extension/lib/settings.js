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
    biEngine: "local",
    // 划词卡片各区块的引擎（标准音标、生词音标一律用本地词典 CMUdict）
    trEngine: "local-1.8b",      // 翻译（实测 100 词约 0.4–1.2 s、免费）：llm（上面的 provider）| local-1.8b | local-7b（课堂逐字稿 App 的本地模型）
    linkEngine: "llm",           // 连音：llm | rules（本地规则）
    senseEngine: "pick",         // 生词释义：pick（词典候选义项 + 大模型依语境挑编号）| dict（词典第一义）| llm（大模型从零写）
    prefetchEnrich: true,        // 小圆点出现时就在背景开始分析           // 双语对照：local（Chrome 内建）| llm（大模型）
  });
})(typeof self !== "undefined" ? self : globalThis);
