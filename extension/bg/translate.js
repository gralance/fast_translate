/* exported LOCAL_SERVER_DOWN, appV1, isAppUp, engineStatus, testCustomEndpoint, translateCard, biTranslate, warmLocalModel, resetTranslateCache */
const { extractJsonObject: parseJson } = FTUtil;
const LOCAL_SERVER = "http://127.0.0.1:5317";
const LOCAL_SERVER_DOWN = "請先啟動課堂逐字稿 App（npm start）";
const APP_PROBE_MS = 300,
  APP_RECHECK_MS = 30000,
  APP_RECHECK_DOWN_MS = 5000;
const CARD_LOCAL_TIMEOUT_MS = 6000;
const BI_LOCAL_TIMEOUT_MS = 10000,
  BI_LLM_TIMEOUT_MS = 20000;
const CUSTOM_TEST_TIMEOUT_MS = 8000;

let app = { url: "", up: false, at: 0 };
let appProbe = null;
const markApp = (up) => {
  app = { url: LOCAL_SERVER, up, at: Date.now() };
};

/**
 * Tells whether the local App answers (cached briefly unless fresh).
 * @returns {Promise<boolean>}
 */
function isAppUp({ fresh = false } = {}) {
  if (
    !fresh &&
    app.url === LOCAL_SERVER &&
    Date.now() - app.at < (app.up ? APP_RECHECK_MS : APP_RECHECK_DOWN_MS)
  )
    return Promise.resolve(app.up);
  appProbe ??= fetch(`${LOCAL_SERVER}/`, { method: "HEAD", signal: AbortSignal.timeout(APP_PROBE_MS) })
    .then(
      () => true,
      () => false,
    )
    .then((up) => {
      markApp(up);
      return up;
    })
    .finally(() => {
      appProbe = null;
    });
  return appProbe;
}

async function bgEngines(s) {
  const appUp = s.localModel in FTEngine.LOCAL_MODELS && (await isAppUp());
  return FTEngine.chain({
    localModel: s.localModel,
    appUp,
    customModel: FTOAI.customEndpoint(s)?.model,
    openaiKey: !!s.openaiKey,
    openaiModel: s.openaiModel,
    chromeAvailable: false,
  });
}

const profileOf = (e, s) => (e.id === "custom" ? FTOAI.customEndpoint(s) : FTOAI.openaiEndpoint(s));

/**
 * Engine state for the settings page.
 * @returns {Promise<object>}
 */
async function engineStatus() {
  const s = await getSettings();
  const appUp = await isAppUp({ fresh: true });
  return {
    appUp,
    hasKey: !!s.openaiKey,
    localModel: s.localModel,
    openaiModel: s.openaiModel,
    customModel: FTOAI.customEndpoint(s)?.model || "",
  };
}

/**
 * Checks a custom endpoint by listing its models.
 * @param {{baseUrl?: string, key?: string, model?: string}} draft unsaved form values
 * @returns {Promise<{baseUrl: string, models: string[]}>}
 */
async function testCustomEndpoint({ baseUrl, key, model }) {
  const s = await getSettings();
  const url = FTOAI.normalizeBaseUrl(baseUrl ?? s.customBaseUrl);
  if (!url) throw new Error("Base URL 必須是 http:// 或 https:// 開頭的網址");
  const ep = {
    id: "custom",
    baseUrl: url,
    key: (key || s.customKey || "").trim(),
    model: model ?? s.customModel,
    promptStyle: "instruct",
  };
  const models = await listModels(ep, AbortSignal.timeout(CUSTOM_TEST_TIMEOUT_MS));
  return { baseUrl: url, models: models.slice(0, 200) };
}

function noEngineError(errors) {
  const e = new Error(
    errors.length
      ? `翻譯失敗：${errors.map(errText).join("；")}`
      : "本地 App 未連線、沒有自訂端點、也沒有 OpenAI API Key",
  );
  e.noEngine = true;
  return e;
}

let appApi = { url: "", v1: undefined };
/**
 * Whether the current App speaks /v1 (undefined until known).
 * @returns {boolean|undefined}
 */
const appV1 = () => (appApi.url === LOCAL_SERVER ? appApi.v1 : undefined);
const rememberAppV1 = (v1) => {
  appApi = { url: LOCAL_SERVER, v1 };
};

const localServerTranslate = (text, model, signal, lang) =>
  withLlmSlot(signal, () => localServerTranslateNow(text, model, signal, lang));
async function localServerTranslateNow(text, model, signal, lang) {
  const out = await appV1Translate(text, model, signal, lang);
  if (out != null) return out;
  throw new Error(LOCAL_SERVER_DOWN + "（App 版本太旧，沒有 /v1：请更新并重新启动）");
}

async function appFetch(url, init, signal) {
  try {
    const res = await fetch(url, { ...init, signal });
    markApp(true);
    return res;
  } catch (e) {
    if (signal?.aborted) throw e;
    markApp(false);
    throw new Error(LOCAL_SERVER_DOWN);
  }
}

async function appV1Translate(text, model, signal, lang) {
  const ep = FTOAI.appEndpoint(LOCAL_SERVER, model);
  const { url, init } = FTOAI.chatRequest(
    ep,
    FTOAI.chatBody(ep, FTOAI.translateMessages(ep, { text, lang })),
  );
  const res = await appFetch(url, init, signal);
  if (res.status === 404) {
    rememberAppV1(false);
    console.warn(LOG, "app has no /v1, using legacy /api/ext/translate");
    return null;
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error("本地模型：" + FTOAI.errorText(j, res.status));
  rememberAppV1(true);
  return FTOAI.chatText(j);
}

const profileTranslate = (ep, text, lang, signal) =>
  withLlmSlot(signal, async () => {
    const req = FTOAI.translateMessages(ep, {
      system: FTEnrich.trSystem(lang, FTLang.langName(lang)),
      text,
      lang,
    });
    return FTEnrich.cleanTranslation(
      await chatText(ep, { ...req, maxTokens: FTEnrich.maxTokensFor(text) }, signal),
    );
  });

/**
 * Card translation through the engine chain.
 * @param {string} text
 * @param {string} lang source language
 * @param {object} s settings
 * @param {AbortSignal} signal
 * @returns {Promise<{text: string, engine: string}>}
 */
async function translateCard(text, lang, s, signal) {
  const errors = [];
  for (const e of await bgEngines(s)) {
    try {
      const out =
        e.id === "local"
          ? await localServerTranslate(
              text,
              e.model,
              AbortSignal.any([signal, AbortSignal.timeout(CARD_LOCAL_TIMEOUT_MS)]),
              lang,
            )
          : await profileTranslate(profileOf(e, s), text, lang, signal);
      return { text: out, engine: e.label };
    } catch (err) {
      if (signal.aborted) throw err;
      errors.push(err);
      console.warn(LOG, `card translate via ${e.label} failed, trying next:`, errText(err));
    }
  }
  throw noEngineError(errors);
}

let biCache;
/** Clears the page-translation cache. */
const resetTranslateCache = () => biCache?.map.clear();
function biSystemPrompt(context, langs = []) {
  const other = [...new Set(langs.filter((l) => l && l !== "en"))];
  const src = other.length
    ? `来源语言：${[...new Set(langs)]
        .map((l) => FTLang.langName(l) || l)
        .join("、")
        .replace("auto", "自动侦测")}（可能混合多种语言，请自动侦测每一条）。`
    : "";
  return `把使用者给的 JSON 字串阵列逐条翻译成自然流畅的繁体中文（台湾用语）。${src}${context ? "背景：" + context + "。" : ""}
专有名词、人名、程式码保留原文。只输出 JSON：{"t":[与输入同样数量与顺序的译文]}，不要其他文字。`;
}

async function biViaProfile(ep, items, context, langs) {
  const signal = AbortSignal.timeout(BI_LLM_TIMEOUT_MS);
  if (ep.promptStyle === "raw")
    return Promise.all(items.map((t, k) => profileTranslate(ep, t, langs[k], signal)));
  const content = await withLlmSlot(null, () =>
    chatText(
      ep,
      {
        json: true,
        messages: [
          { role: "system", content: biSystemPrompt(context, langs) },
          { role: "user", content: JSON.stringify(items) },
        ],
      },
      signal,
    ),
  );
  return parseJson(content)?.t;
}

const biViaLocal = (model, items, langs) =>
  Promise.all(
    items.map((t, k) => localServerTranslate(t, model, AbortSignal.timeout(BI_LOCAL_TIMEOUT_MS), langs[k])),
  );

/**
 * Translates page paragraphs (cached) for bilingual mode.
 * @param {string[]} texts
 * @param {string} [context] page title or similar
 * @param {string[]} [langs] detected source languages
 * @returns {Promise<{out: string[], engine: string|null}>}
 */
async function biTranslate(texts, context = "", langs = []) {
  biCache ??= new FTUtil.LRU(3000);
  const s = await getSettings();
  const out = texts.map((t) => biCache.get(t));
  const todo = texts.map((_, i) => i).filter((i) => out[i] == null);
  if (!todo.length) return { out: FTZh.localizeZh(out, s), engine: null };
  const items = todo.map((i) => texts[i]);
  const itemLangs = todo.map((i) => langs?.[i] || "");
  const errors = [];
  for (const e of await bgEngines(s)) {
    try {
      const arr =
        e.id === "local"
          ? await biViaLocal(e.model, items, itemLangs)
          : await biViaProfile(profileOf(e, s), items, context, itemLangs);
      if (!Array.isArray(arr) || arr.length !== items.length) throw new Error("译文数量不符");
      todo.forEach((i, k) => {
        out[i] = String(arr[k] || "");
        if (out[i]) biCache.set(texts[i], out[i]);
      });
      return { out: FTZh.localizeZh(out, s), engine: FTEngine.longLabel(e) };
    } catch (err) {
      errors.push(err);
      console.warn(LOG, `bilingual translate via ${e.label} failed, trying next:`, errText(err));
    }
  }
  throw noEngineError(errors);
}

/** Loads the local model in the App ahead of use. */
async function warmLocalModel() {
  const s = await getSettings();
  const m = FTEngine.LOCAL_MODELS[s.localModel];
  if (!m || !(await isAppUp())) return;
  warmApp(m.file)
    .then((st) => console.log(LOG, "local model warm", m.file, st))
    .catch(() => console.warn(LOG, "local model warm failed:", LOCAL_SERVER_DOWN));
}

async function warmApp(file) {
  const post = (path, body) =>
    fetch(`${LOCAL_SERVER}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const r = await post("/v1/chat/completions", { model: file, warm: true, messages: [] });
  rememberAppV1(r.status !== 404);
  return r.status;
}
