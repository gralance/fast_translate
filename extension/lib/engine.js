// FTEngine：翻译引擎链（纯函数；background、设定页、单元测试共用）
//   所有翻译界面（选字卡片、整页双语、YouTube、PDF）都用同一条链，固定优先顺序：
//   1. 本地模型（课堂逐字稿 App，HY-MT 1.8B / Hunyuan-MT 7B）— App 连得上才用
//   2. 自订 OpenAI 相容端点（Ollama、LM Studio、OpenRouter…）— 设了 base URL 与模型才用
//   3. OpenAI — 有 API Key 才用
//   4. Chrome 内建翻译 — 最后手段（只能在网页 / 扩充页面执行，service worker 没有 Translator API）
(function (g) {
  if (g.FTEngine) return;

  const LOCAL_MODELS = Object.freeze({
    "1.8b": Object.freeze({ file: "HY-MT1.5-1.8B-Q8_0.gguf", label: "HY-MT 1.8B" }),
    "7b": Object.freeze({ file: "Hunyuan-MT-7B.Q4_K_M.gguf", label: "Hunyuan-MT 7B" }),
  });
  const CHROME_LABEL = "Chrome 內建";

  /**
   * 依目前状况排出可用的引擎（第一个就是要用的，失败再往下）。
   * @param {{ localModel?: string, appUp?: boolean, customModel?: string, openaiKey?: boolean|string, openaiModel?: string, chromeAvailable?: boolean }} st
   *   customModel：自订端点的模型名称（呼叫端只在 base URL 有效时传入）
   * @returns {{ id: "local"|"custom"|"openai"|"chrome", label: string, model?: string }[]}
   */
  function chain({ localModel, appUp, customModel, openaiKey, openaiModel, chromeAvailable }) {
    const out = [];
    const m = LOCAL_MODELS[localModel];
    if (m && appUp) out.push({ id: "local", label: m.label, model: m.file });
    if (customModel) out.push({ id: "custom", label: customModel, model: customModel });
    if (openaiKey) out.push({ id: "openai", label: `OpenAI ${openaiModel}`, model: openaiModel });
    if (chromeAvailable) out.push({ id: "chrome", label: CHROME_LABEL });
    return out;
  }

  /** 整页 / 提示用的较完整名称：本地模型加上「本地」、自订端点加上「自訂端點」 */
  const longLabel = (e) => (e.id === "local" ? `本地 ${e.label}` : e.id === "custom" ? `自訂端點 ${e.label}` : e.id === "chrome" ? `${CHROME_LABEL}翻譯` : e.label);

  // Chrome 内建翻译依序尝试的目标语言（BCP-47 写法不同，各版本 Chrome 支援的不一样）；简体的译文之后经 s2twp 转繁体
  const BUILTIN_TARGETS = Object.freeze(["zh-Hant", "zh-TW", "zh", "zh-Hans"]);
  const isSimplifiedTarget = (t) => t === "zh" || t === "zh-Hans";

  /**
   * Chrome 内建翻译要用哪个目标语言、现在能做什么（纯函数）。
   *   优先 zh-Hant；只支援简体就用 zh（译文之后经 s2twp 转繁体）。
   *   需要下载的模型只能在使用者手势（点击 / 按键）中建立：没有手势就等下一次手势。
   *   已经可用的目标优先于需要下载的目标。
   * @param {Record<string, string>} avail  目标语言 → availability（"available"|"downloadable"|"downloading"|"unavailable"）
   * @param {boolean} gesture  目前有没有使用者手势（navigator.userActivation.isActive）
   * @returns {{ target: string|null, action: "use"|"download"|"need-gesture"|"none" }}
   */
  function builtinPlan(avail, gesture) {
    const ready = BUILTIN_TARGETS.find((t) => avail[t] === "available");
    if (ready) return { target: ready, action: "use" };
    const dl = BUILTIN_TARGETS.find((t) => avail[t] === "downloadable" || avail[t] === "downloading");
    if (dl) return { target: dl, action: gesture ? "download" : "need-gesture" };
    return { target: null, action: "none" };
  }

  /** 在目前的环境（网页 / 扩充页面）查询每个目标语言的 availability；不支援 API 回传 null */
  async function builtinAvailability(source = "en") {
    if (!("Translator" in g)) return null;
    const out = {};
    for (const t of BUILTIN_TARGETS) out[t] = await g.Translator.availability({ sourceLanguage: source, targetLanguage: t }).catch((e) => `error: ${e.message}`);
    return out;
  }

  g.FTEngine = Object.freeze({ LOCAL_MODELS, CHROME_LABEL, chain, longLabel, builtinPlan, builtinAvailability, BUILTIN_TARGETS, isSimplifiedTarget });
})(typeof self !== "undefined" ? self : globalThis);
