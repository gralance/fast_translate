// FastTranslate 双语翻译共用模组：整页对照、YouTube 字幕、PDF 都用它
// 引擎：local = Chrome 内建 Translator（免费、即时）；llm = 经 background 调用大模型（品质较好）
(() => {
  if (self.FTBi) return;
  const cache = new Map();
  let translatorPromise = null;
  let enginePromise = null;

  function getEngine() {
    enginePromise ??= new Promise((res) => {
      try { chrome.storage.local.get({ biEngine: "local" }, (s) => res(s.biEngine || "local")); }
      catch { res("local"); }
    });
    return enginePromise;
  }

  function getTranslator() {
    if (translatorPromise) return translatorPromise;
    translatorPromise = (async () => {
      if (!("Translator" in self)) return null;
      const opts = { sourceLanguage: "en", targetLanguage: "zh-Hant" };
      const a = await Translator.availability(opts);
      if (a === "unavailable") return null;
      if (a !== "available" && !navigator.userActivation?.isActive) return null;
      return Translator.create(opts);
    })().catch(() => null);
    translatorPromise.then((t) => { if (!t) translatorPromise = null; }); // 不可用时下次再试（例如等到有使用者手势才能下载）
    return translatorPromise;
  }

  async function viaLLM(texts, context) {
    const r = await chrome.runtime.sendMessage({ type: "bi-translate", texts, context });
    if (!r?.ok) throw new Error(r?.error || "大模型翻译失败");
    return r.out;
  }

  async function viaLocal(texts) {
    const tr = await getTranslator();
    if (!tr) return null;
    return Promise.all(texts.map((t) => tr.translate(t).catch(() => "")));
  }

  // texts: string[] → Promise<string[]>（顺序相同）
  async function translate(texts, { context = "" } = {}) {
    const out = new Array(texts.length);
    const todo = [], idx = [];
    texts.forEach((t, i) => {
      const c = cache.get(t);
      if (c != null) out[i] = c; else { todo.push(t); idx.push(i); }
    });
    if (todo.length) {
      const engine = await getEngine();
      let res = null;
      if (engine === "llm") res = await viaLLM(todo, context).catch((e) => { console.warn("[ft:bitrans] LLM translate failed, falling back to local", e); return null; });
      if (!res) res = await viaLocal(todo);
      if (!res) res = await viaLLM(todo, context); // 本地不可用时退回大模型
      res.forEach((t, k) => { out[idx[k]] = t || ""; if (t) cache.set(todo[k], t); });
    }
    return out;
  }

  // 粗略判断是否需要翻译：有足够英文字母、而且不是以中文为主
  function isEnglish(text) {
    const latin = (text.match(/[A-Za-z]/g) || []).length;
    const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length;
    return latin >= 3 && cjk < latin * 0.2 && /[A-Za-z]{2,}/.test(text);
  }

  self.FTBi = { translate, isEnglish, getTranslator };
})();
