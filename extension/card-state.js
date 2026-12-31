(() => {
  if (self.FTCardState) return;

  const SECTIONS = ["tr", "ipa", "link", "vocab"];

  /**
   * Stores a finished card section.
   * @param {object} me card state
   * @param {"tr"|"ipa"|"link"|"vocab"} name
   * @param {object} data
   */
  function applySection(me, name, data) {
    if (name === "tr") {
      me.translation = data.text;
      me.trEngine = data.engine || "";
    } else if (name === "ipa") me.ipa = data;
    else if (name === "link") me.linking = data.items || [];
    else if (name === "vocab") me.words = data.words || [];
    me.sec[name] = "done";
  }

  /**
   * Initial state of a translation card.
   * @param {string} text selected text
   * @returns {object}
   */
  function newCardState(text) {
    return {
      text,
      rate: 1,
      translation: "",
      ipa: null,
      linking: [],
      words: [],
      sec: Object.fromEntries(SECTIONS.map((n) => [n, "loading"])),
      status: "",
      error: "",
      offline: false,
      timedOut: false,
      rx: { received: 0, ignored: 0, errors: 0, why: "" },
      showWeak: true,
      vocabOpen: true,
      linkOpen: true,
      paused: false,
      traceId: "",
      timeline: [],
      debug: false,
      rec: null,
      score: null,
      localData: null,
      localTranslation: "",
      builtinDone: false,
      trEngine: "",
      trError: "",
    };
  }

  /**
   * Tells whether no card section is still loading.
   * @returns {boolean}
   */
  const allSectionsDone = (me) => SECTIONS.every((n) => me.sec[n] !== "loading");

  /**
   * Tells whether shadowing is recording or being scored.
   * @returns {boolean}
   */
  const isRecBusy = (me) => me.rec === "recording" || me.rec === "starting" || me.rec === "scoring";

  /**
   * Status line for the speech engine in use.
   * @param {{engine: string, warn?: string}} m
   * @returns {string}
   */
  const speakingStatus = (m) =>
    m.engine === "system" ? (m.warn ? "云端语音失败，改用系统语音" : "系统语音") : `语音：${m.engine}`;

  const MIC_DENIED_MSG = "尚未授权麦克风：请点扩展图标打开设定页，按「授权麦克风」后再试。";

  /**
   * Diagnostic suffix shown when a card times out.
   * @param {object|null} d background diagnostics
   * @param {object} me card state
   * @returns {string}
   */
  function diagnosisText(d, me) {
    const rx = `卡片收到 ${me.rx.received}`;
    if (!d) return ` 〔诊断：背景程式没有回应，${rx}〕`;
    const last = d.lastEnrich ? `${d.lastEnrich.step}，${d.lastEnrich.agoSec}s 前` : "无（背景没收到请求）";
    const port = d.port
      ? `，背景送出 ${d.port.posted}／失败 ${d.port.failed}${d.port.lastError ? "（" + d.port.lastError + "）" : ""}${d.port.handlerError ? "，错误：" + d.port.handlerError : ""}`
      : "";
    const ignored =
      me.rx.ignored || me.rx.errors ? `（忽略 ${me.rx.ignored}、出错 ${me.rx.errors}：${me.rx.why}）` : "";
    return ` 〔诊断：背景 v${d.version}，已运行 ${d.upSec}s，词典${d.dict ? "已载入" : "未载入"}，进行中 ${d.inflight}，最后请求 ${last}${port}，${rx}${ignored}〕`;
  }

  self.FTCardState = {
    SECTIONS,
    applySection,
    newCardState,
    allSectionsDone,
    isRecBusy,
    speakingStatus,
    MIC_DENIED_MSG,
    diagnosisText,
  };
})();
