(function (g) {
  if (g.FTEngine) return;

  const LOCAL_MODELS = Object.freeze({
    "1.8b": Object.freeze({ file: "HY-MT1.5-1.8B-Q8_0.gguf", label: "HY-MT 1.8B" }),
    "7b": Object.freeze({ file: "Hunyuan-MT-7B.Q4_K_M.gguf", label: "Hunyuan-MT 7B" }),
  });
  const CHROME_LABEL = "Chrome 內建";

  function chain({ localModel, appUp, customModel, openaiKey, openaiModel, chromeAvailable }) {
    const out = [];
    const m = LOCAL_MODELS[localModel];
    if (m && appUp) out.push({ id: "local", label: m.label, model: m.file });
    if (customModel) out.push({ id: "custom", label: customModel, model: customModel });
    if (openaiKey) out.push({ id: "openai", label: `OpenAI ${openaiModel}`, model: openaiModel });
    if (chromeAvailable) out.push({ id: "chrome", label: CHROME_LABEL });
    return out;
  }

  const longLabel = (e) =>
    e.id === "local"
      ? `本地 ${e.label}`
      : e.id === "custom"
        ? `自訂端點 ${e.label}`
        : e.id === "chrome"
          ? `${CHROME_LABEL}翻譯`
          : e.label;

  const BUILTIN_TARGETS = Object.freeze(["zh-Hant", "zh-TW", "zh", "zh-Hans"]);
  const isSimplifiedTarget = (t) => t === "zh" || t === "zh-Hans";

  function builtinPlan(avail, gesture) {
    const ready = BUILTIN_TARGETS.find((t) => avail[t] === "available");
    if (ready) return { target: ready, action: "use" };
    const dl = BUILTIN_TARGETS.find((t) => avail[t] === "downloadable" || avail[t] === "downloading");
    if (dl) return { target: dl, action: gesture ? "download" : "need-gesture" };
    return { target: null, action: "none" };
  }

  async function builtinAvailability(source = "en") {
    if (!("Translator" in g)) return null;
    const out = {};
    for (const t of BUILTIN_TARGETS)
      out[t] = await g.Translator.availability({ sourceLanguage: source, targetLanguage: t }).catch(
        (e) => `error: ${e.message}`,
      );
    return out;
  }

  g.FTEngine = Object.freeze({
    LOCAL_MODELS,
    CHROME_LABEL,
    chain,
    longLabel,
    builtinPlan,
    builtinAvailability,
    BUILTIN_TARGETS,
    isSimplifiedTarget,
  });
})(typeof self !== "undefined" ? self : globalThis);
