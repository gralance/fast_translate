(() => {
  if (self.FTBi) return;
  const cache = new Map();
  const CHROME_ENGINE = "Chrome 內建翻譯";

  try {
    chrome.storage.onChanged.addListener((c) => {
      if (c.zhTaiwanize || c.localModel || c.openaiKey || c.customBaseUrl || c.customModel || c.customKey)
        cache.clear();
    });
  } catch (e) {
    console.warn("[ft:bitrans] cannot watch settings", e);
  }

  const translators = new Map();
  const wanted = new Set();
  const dlListeners = new Set();
  /**
   * Subscribes to Chrome translation-model download events.
   * @param {(event: {state: string}) => void} cb
   * @returns {() => boolean} unsubscribe
   */
  const onDownload = (cb) => {
    dlListeners.add(cb);
    return () => dlListeners.delete(cb);
  };
  const trace = (step, extra) => self.FTTrace?.step("bitrans", null, step, extra);
  const downloading = new Set();
  function emit(ev) {
    if (ev.state === "start") downloading.add(ev.lang);
    else if (ev.state === "ready" || ev.state === "failed") downloading.delete(ev.lang);
    trace(`builtin ${ev.state}`, ev);
    dlListeners.forEach((cb) => {
      try {
        cb(ev);
      } catch (e) {
        console.warn("[ft:bitrans] download listener failed", e);
      }
    });
  }

  let armed = false;
  function armGesture() {
    if (armed) return;
    armed = true;
    const fire = () => {
      armed = false;
      removeEventListener("pointerdown", fire, true);
      removeEventListener("keydown", fire, true);
      self.FTLang?.prepareDetector?.();
      for (const l of [...wanted]) {
        translators.delete(l);
        getTranslator(l);
      }
    };
    addEventListener("pointerdown", fire, true);
    addEventListener("keydown", fire, true);
  }

  async function openTranslator(lang) {
    const avail = await FTEngine.builtinAvailability(lang);
    const plan = FTEngine.builtinPlan(avail, !!navigator.userActivation?.isActive);
    trace("builtin plan", { lang, avail, ...plan });
    if (plan.action === "none") return null;
    if (plan.action === "need-gesture") {
      if (!wanted.has(lang)) {
        wanted.add(lang);
        emit({ lang, state: "need-gesture", pct: 0 });
      }
      armGesture();
      return null;
    }
    const download = plan.action === "download";
    if (download) emit({ lang, state: "start", pct: 0 });
    try {
      const tr = await Translator.create({
        sourceLanguage: lang,
        targetLanguage: plan.target,
        ...(download
          ? {
              monitor(m) {
                m.addEventListener("downloadprogress", (e) =>
                  emit({ lang, state: "progress", pct: Math.round(e.loaded * 100) }),
                );
              },
            }
          : {}),
      });
      tr.simplified = FTEngine.isSimplifiedTarget(plan.target);
      wanted.delete(lang);
      if (download) emit({ lang, state: "ready", pct: 100 });
      return tr;
    } catch (e) {
      if (e?.name === "NotAllowedError") {
        wanted.add(lang);
        armGesture();
        if (download) emit({ lang, state: "need-gesture", pct: 0 });
        return null;
      }
      if (download) emit({ lang, state: "failed", pct: 0 });
      throw e;
    }
  }
  /**
   * Returns a cached Chrome Translator for a source language, or null when unavailable.
   * @param {string} [lang]
   * @returns {Promise<object|null>}
   */
  function getTranslator(lang = "en") {
    if (!lang || lang === "auto" || lang === "zh") return Promise.resolve(null);
    if (translators.has(lang)) return translators.get(lang);
    const p = (async () => ("Translator" in self ? openTranslator(lang) : null))().catch((e) => {
      console.warn("[ft:bitrans] Translator unavailable for", lang, e);
      return null;
    });
    translators.set(lang, p);
    p.then((t) => {
      if (!t && translators.get(lang) === p) translators.delete(lang);
    });
    return p;
  }

  async function viaBackground(texts, context, langs) {
    const r = await chrome.runtime.sendMessage({ type: "bi-translate", texts, context, langs });
    if (r?.ok) return r;
    const e = new Error(r?.error || "背景程式没有回应");
    e.noEngine = !!r?.noEngine;
    throw e;
  }

  async function viaBuiltin(texts, langs) {
    const res = new Array(texts.length).fill(null);
    let simplified = false;
    const groups = new Map();
    langs.forEach((l, i) => {
      if (!groups.has(l)) groups.set(l, []);
      groups.get(l).push(i);
    });
    await Promise.all(
      [...groups].map(async ([l, idx]) => {
        const tr = await Promise.race([
          getTranslator(l),
          new Promise((r) => setTimeout(() => r(null), 1500)),
        ]);
        if (!tr) return;
        simplified ||= tr.simplified;
        await Promise.all(
          idx.map(async (i) => {
            res[i] = await Promise.race([
              tr.translate(texts[i]),
              new Promise((_, rej) => setTimeout(() => rej(new Error("built-in translate timeout")), 8000)),
            ]).catch((e) => {
              console.warn("[ft:bitrans] built-in translate failed", l, e);
              return "";
            });
          }),
        );
      }),
    );
    return toTaiwan(res, simplified);
  }

  async function toTaiwan(res, force = false) {
    const k = res.map((t, i) => (t ? i : -1)).filter((i) => i >= 0);
    if (!k.length) return res;
    try {
      const r = await chrome.runtime.sendMessage({ type: "zh-tw", texts: k.map((i) => res[i]), force });
      if (!r?.ok) throw new Error(r?.error || "no reply");
      k.forEach((i, j) => {
        res[i] = r.out[j];
      });
    } catch (e) {
      console.warn("[ft:bitrans] zh-tw conversion failed, showing unconverted text", e);
    }
    return res;
  }

  const detectLang = (t) => (self.FTLang ? self.FTLang.detect(t) : Promise.resolve("en"));

  /**
   * Translates page texts to Traditional Chinese through the background engines, falling back to Chrome's built-in Translator.
   * @param {string[]} texts
   * @param {{context?: string, onEngine?: (engine: string) => void}} [options]
   * @returns {Promise<string[]>} translations in input order (empty string when one fails)
   */
  async function translate(texts, { context = "", onEngine } = {}) {
    const out = new Array(texts.length);
    const todo = [],
      idx = [];
    texts.forEach((t, i) => {
      const c = cache.get(t);
      if (c != null) out[i] = c;
      else {
        todo.push(t);
        idx.push(i);
      }
    });
    if (todo.length) {
      const langs = await Promise.all(todo.map(detectLang));
      let res = null,
        engine = null;
      try {
        ({ out: res, engine } = await viaBackground(todo, context, langs));
      } catch (e) {
        if (!e.noEngine) console.warn("[ft:bitrans] background translate failed, using Chrome built-in", e);
        else if (e.message) console.warn("[ft:bitrans]", e.message);
      }
      if (!res) {
        res = await viaBuiltin(todo, langs);
        if (res.every((r) => r == null))
          throw new Error(
            downloading.size
              ? "正在下載 Chrome 內建翻譯模型，完成後會自動翻譯"
              : wanted.size
                ? "Chrome 內建翻譯模型需要下載：點一下網頁任意處即可開始（或開啟課堂逐字稿 App / 設定 OpenAI API Key）"
                : "沒有可用的翻譯引擎：請開啟課堂逐字稿 App，或在設定頁填入 OpenAI API Key",
          );
        engine = CHROME_ENGINE;
      }
      if (engine) onEngine?.(engine);
      res.forEach((t, k) => {
        out[idx[k]] = t || "";
        if (t) cache.set(todo[k], t);
      });
    }
    return out;
  }

  /**
   * Translates one text with Chrome's built-in Translator.
   * @param {string} text
   * @param {string} lang source language code
   * @returns {Promise<string|null>}
   */
  async function translateBuiltin(text, lang) {
    const [t] = await viaBuiltin([text], [lang]);
    return t ?? null;
  }

  /**
   * Tells whether text has enough non-Chinese letters to need translation.
   * @param {string} text
   * @returns {boolean}
   */
  function needsTranslation(text) {
    const t = String(text || "");
    if (self.FTLang?.isMostlyChinese(t)) return false;
    const letters = (
      t.match(/[A-Za-z\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\uac00-\ud7af\u3400-\u9fff]/g) || []
    ).length;
    return letters >= 3;
  }

  self.FTBi = {
    translate,
    translateBuiltin,
    needsTranslation,
    getTranslator,
    onDownload,
    CHROME_ENGINE,
    builtinState: () => (downloading.size ? "downloading" : wanted.size ? "need-gesture" : ""),
  };
})();
