// FTEngine：翻译引擎链（纯函数；background、设定页、单元测试共用）
//   所有翻译界面（选字卡片、整页双语、YouTube、PDF）都用同一条链，固定优先顺序：
//   1. 本地模型（课堂逐字稿 App，HY-MT 1.8B / Hunyuan-MT 7B）— App 连得上才用
//   2. OpenAI — 有 API Key 才用
//   3. Chrome 内建翻译 — 最后手段（只能在网页 / 扩充页面执行，service worker 没有 Translator API）
(function (g) {
  if (g.FTEngine) return;

  const LOCAL_MODELS = Object.freeze({
    "1.8b": Object.freeze({ file: "HY-MT1.5-1.8B-Q8_0.gguf", label: "HY-MT 1.8B" }),
    "7b": Object.freeze({ file: "Hunyuan-MT-7B.Q4_K_M.gguf", label: "Hunyuan-MT 7B" }),
  });
  const CHROME_LABEL = "Chrome 內建";

  /**
   * 依目前状况排出可用的引擎（第一个就是要用的，失败再往下）。
   * @param {{ localModel?: string, appUp?: boolean, openaiKey?: boolean|string, openaiModel?: string, chromeAvailable?: boolean }} st
   * @returns {{ id: "local"|"openai"|"chrome", label: string, model?: string }[]}
   */
  function chain({ localModel, appUp, openaiKey, openaiModel, chromeAvailable }) {
    const out = [];
    const m = LOCAL_MODELS[localModel];
    if (m && appUp) out.push({ id: "local", label: m.label, model: m.file });
    if (openaiKey) out.push({ id: "openai", label: `OpenAI ${openaiModel}`, model: openaiModel });
    if (chromeAvailable) out.push({ id: "chrome", label: CHROME_LABEL });
    return out;
  }

  /** 整页 / 提示用的较完整名称：本地模型加上「本地」 */
  const longLabel = (e) => (e.id === "local" ? `本地 ${e.label}` : e.id === "chrome" ? `${CHROME_LABEL}翻譯` : e.label);

  g.FTEngine = Object.freeze({ LOCAL_MODELS, CHROME_LABEL, chain, longLabel });
})(typeof self !== "undefined" ? self : globalThis);
