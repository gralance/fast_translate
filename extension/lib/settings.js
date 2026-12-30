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
    ytFontAdj: "-8",             // YouTube 双语字幕大小微调（px，相对自动大小；负数＝变小）
    // 划词卡片各区块的引擎（标准音标、生词音标一律用本地词典 CMUdict）
    trEngine: "llm",             // 翻译：llm（上面的 provider，扩展可独立使用）| local-1.8b | local-7b（选用：需另外开着课堂逐字稿 App；没开时自动改用 llm）
    linkEngine: "llm",           // 连音：llm | rules（本地规则）
    senseEngine: "pick",         // 生词释义：pick（词典候选义项 + 大模型依语境挑编号）| dict（词典第一义）| llm（大模型从零写）
    vocabOpen: true,             // 卡片的生词区块预设展开（点标题收合，记住使用者的选择）
    linkOpen: true,              // 卡片的连音区块预设展开（同上）
    zhTaiwanize: true,           // 所有中文输出转台湾正体用语（OpenCC s2twp：软件→軟體、视频→影片）
    showWeak: true,              // 卡片显示常见弱读（去重、精简成一行）
    debugMode: false,            // 除错模式：卡片显示追踪时间线
    prefetchEnrich: true,        // 小圆点出现时就在背景开始分析
  });
})(typeof self !== "undefined" ? self : globalThis);
