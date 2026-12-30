// FastTranslate 双语翻译共用模组：整页对照、YouTube 字幕、PDF 都用它
// 引擎：local = Chrome 内建 Translator（免费、即时）；llm = 经 background 调用大模型（品质较好）
(() => {
  if (self.FTBi) return;
  const cache = new Map();
  let enginePromise = null;

  function getEngine() {
    enginePromise ??= new Promise((res) => {
      try { chrome.storage.local.get({ biEngine: "local" }, (s) => res(s.biEngine || "local")); }
      catch { res("local"); }
    });
    return enginePromise;
  }
  // 设定页改了双语引擎：下一批就生效（不必重新整理网页）
  try { chrome.storage.onChanged.addListener((c) => {
    if (c.biEngine) enginePromise = null;
    if (c.zhTaiwanize) cache.clear(); // 已转换过的译文要依新设定重新取得
  }); }
  catch (e) { console.warn("[ft:bitrans] cannot watch settings", e); }

  // Chrome 内建 Translator：每个来源语言一个实例（缓存）；不支援的语言对回传 null
  const translators = new Map();
  function getTranslator(lang = "en") {
    if (!lang || lang === "auto" || lang === "zh") return Promise.resolve(null);
    if (translators.has(lang)) return translators.get(lang);
    const p = (async () => {
      if (!("Translator" in self)) return null;
      const opts = { sourceLanguage: lang, targetLanguage: "zh-Hant" };
      const a = await Translator.availability(opts);
      if (a === "unavailable") return null;
      if (a !== "available" && !navigator.userActivation?.isActive) return null;
      return Translator.create(opts);
    })().catch((e) => { console.warn("[ft:bitrans] Translator unavailable for", lang, e); return null; });
    translators.set(lang, p);
    p.then((t) => { if (!t) translators.delete(lang); }); // 不可用时下次再试（例如等到有使用者手势才能下载）
    return p;
  }

  // langs：每段的来源语言（背景用来选提示词 / 传给本地模型）
  async function viaLLM(texts, context, langs, local = false) {
    const r = await chrome.runtime.sendMessage({ type: "bi-translate", texts, context, langs, local });
    if (!r?.ok) throw new Error(r?.error || "大模型翻译失败");
    return r.out;
  }

  // 依语言分组用 Chrome 内建翻译；没有该语言模型的段落留空（null）
  async function viaLocal(texts, langs) {
    const res = new Array(texts.length).fill(null);
    const groups = new Map();
    langs.forEach((l, i) => { if (!groups.has(l)) groups.set(l, []); groups.get(l).push(i); });
    await Promise.all([...groups].map(async ([l, idx]) => {
      // 模型还在下载（create 未完成）就先不等：这批交给本地模型 / 大模型，下载完成后的批次再用内建翻译
      const tr = await Promise.race([getTranslator(l), new Promise((r) => setTimeout(() => r(null), 1500))]);
      if (!tr) return;
      await Promise.all(idx.map(async (i) => { res[i] = await Promise.race([tr.translate(texts[i]), new Promise((_, rej) => setTimeout(() => rej(new Error("built-in translate timeout")), 8000))]).catch((e) => { console.warn("[ft:bitrans] built-in translate failed", l, e); return ""; }); }));
    }));
    return toTaiwan(res);
  }

  // Chrome 内建翻译的「繁中」常带大陆用语（视频、信息）：交给 background 的 FTZh 转台湾用语（字典只在背景载入）
  async function toTaiwan(res) {
    const k = res.map((t, i) => (t ? i : -1)).filter((i) => i >= 0);
    if (!k.length) return res;
    try {
      const r = await chrome.runtime.sendMessage({ type: "zh-tw", texts: k.map((i) => res[i]) });
      if (!r?.ok) throw new Error(r?.error || "no reply");
      k.forEach((i, j) => { res[i] = r.out[j]; });
    } catch (e) { console.warn("[ft:bitrans] zh-tw conversion failed, showing unconverted text", e); }
    return res;
  }

  const detectLang = (t) => (self.FTLang ? self.FTLang.detect(t) : Promise.resolve("en"));

  // texts: string[] → Promise<string[]>（顺序相同）；每段自动侦测来源语言
  async function translate(texts, { context = "" } = {}) {
    const out = new Array(texts.length);
    const todo = [], idx = [];
    texts.forEach((t, i) => {
      const c = cache.get(t);
      if (c != null) out[i] = c; else { todo.push(t); idx.push(i); }
    });
    if (todo.length) {
      const langs = await Promise.all(todo.map(detectLang));
      const engine = await getEngine();
      let res = null;
      if (engine === "llm") res = await viaLLM(todo, context, langs).catch((e) => { console.warn("[ft:bitrans] LLM translate failed, falling back to local", e); return null; });
      if (!res) {
        res = await viaLocal(todo, langs);
        const miss = res.map((r, k) => (r == null ? k : -1)).filter((k) => k >= 0);
        if (miss.length) { // 内建翻译不支援的语言（或不可用）：交给背景（本地模型或大模型）
          const more = await viaLLM(miss.map((k) => todo[k]), context, miss.map((k) => langs[k]), true);
          miss.forEach((k, j) => { res[k] = more[j]; });
        }
      }
      res.forEach((t, k) => { out[idx[k]] = t || ""; if (t) cache.set(todo[k], t); });
    }
    return out;
  }

  // 粗略判断是否需要翻译：有足够文字、而且不是以中文为主（任何语言）
  function needsTranslation(text) {
    const t = String(text || "");
    if (self.FTLang?.isMostlyChinese(t)) return false;
    const letters = (t.match(/[A-Za-z\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\uac00-\ud7af\u3400-\u9fff]/g) || []).length;
    return letters >= 3;
  }

  self.FTBi = { translate, needsTranslation, getTranslator };
})();
