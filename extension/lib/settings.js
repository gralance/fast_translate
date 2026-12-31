// FTSettings：设定的预设值与旧设定迁移（background 与设定页共用，避免两份不同步）
(function (g) {
  if (g.FT_DEFAULTS) return;
  g.FT_DEFAULTS = Object.freeze({
    localModel: "1.8b",          // 翻译引擎链第一顺位的本地模型：1.8b | 7b | off（需另外开着课堂逐字稿 App；连不上就跳过）
    customBaseUrl: "",           // 自订 OpenAI 相容端点（Ollama http://localhost:11434/v1、LM Studio http://localhost:1234/v1…）；引擎链第二顺位
    customModel: "",             // 自订端点的模型名称（与 base URL 都设了才用）
    customKey: "",               // 自订端点的 API Key（选填；本地服务通常不需要）
    openaiKey: "",
    openaiModel: "gpt-6-luna",
    level: "TOEFL iBT 100 分（词汇量约 8,000–10,000）",
    prefetchAudio: true,
    ttsEngine: "auto",           // auto（有 OpenAI key 用 OpenAI，否则系统语音）| openai | system
    openaiTtsModel: "gpt-realtime-2.1-mini",
    openaiVoice: "marin",
    vocabThreshold: "8000",
    evalModel: "gpt-audio-1.5",
    ytFontAdj: "-8",             // YouTube 双语字幕大小微调（px，相对自动大小；负数＝变小）
    // 划词卡片的大模型区块（有 OpenAI key 才用，否则一律本地规则 / 词典；音标一律用本地词典 CMUdict）
    linkEngine: "llm",           // 连音：llm | rules（本地规则）
    senseEngine: "pick",         // 生词释义：pick（词典候选义项 + 大模型依语境挑编号）| dict（词典第一义）| llm（大模型从零写）
    vocabOpen: true,             // 卡片的生词区块预设展开（点标题收合，记住使用者的选择）
    linkOpen: true,              // 卡片的连音区块预设展开（同上）
    zhTaiwanize: true,           // 所有中文输出转台湾正体用语（OpenCC s2twp：软件→軟體、视频→影片）
    showWeak: true,
    pageFab: true,               // 网页右下角显示「译」浮动按钮（整页翻译对照 / 回到原文）
    pageFabY: 96,                // 浮动按钮离视窗底部的距离（px，拖曳后记住）              // 卡片显示常见弱读（去重、精简成一行）
    debugMode: false,            // 除错模式：卡片显示追踪时间线
    prefetchEnrich: true,        // 小圆点出现时就在背景开始分析
  });

  // 已移除的设定（0.9.0：Claude / Google TTS / 分开的翻译引擎选单）：迁移时从储存空间删除
  const REMOVED = Object.freeze(["provider", "anthropicKey", "claudeModel", "googleKey", "voice", "biEngine", "trEngine"]);

  /**
   * 旧设定 → 新设定（纯函数）。stored：chrome.storage.local 的内容。
   * @returns {{ set: Record<string, unknown>, remove: string[] }}
   */
  function migrate(stored) {
    const set = {};
    if (stored.localModel == null) set.localModel = stored.trEngine === "local-7b" ? "7b" : "1.8b";
    if (stored.ttsEngine === "google") set.ttsEngine = "auto";
    return { set, remove: REMOVED.filter((k) => k in stored) };
  }

  g.FTSettings = Object.freeze({ REMOVED, migrate });
})(typeof self !== "undefined" ? self : globalThis);
