// 翻译引擎链（选字卡片、整页双语、YouTube、PDF、工具列弹窗共用）：本地模型（课堂逐字稿 App）→ 自订 OpenAI 相容端点 → OpenAI → Chrome 内建
//   Chrome 内建翻译只能在网页 / 扩充页面执行：这里两者都不能用时丢出 noEngine 错误，由呼叫端改用内建翻译
//   App 连线状态有缓存（探测 ≤ 300 ms；连上时每 30 s、没连上时每 5 s 重新判断，请求失败立即标记），App 没开时请求不会等
/* exported LOCAL_SERVER_DOWN, appV1, isAppUp, engineStatus, testCustomEndpoint, translateCard, biTranslate, warmLocalModel, resetTranslateCache */
const { extractJsonObject: parseJson } = FTUtil;
const LOCAL_SERVER = "http://127.0.0.1:5317";
const LOCAL_SERVER_DOWN = "請先啟動課堂逐字稿 App（npm start）";
const APP_PROBE_MS = 300, APP_RECHECK_MS = 30000, APP_RECHECK_DOWN_MS = 5000; // 没开时探测很便宜（连线立刻被拒），App 开起来几秒内就会用到
const CARD_LOCAL_TIMEOUT_MS = 6000; // 卡片区块上限 12 s：本地模型卡住时还来得及改用 OpenAI
const BI_LOCAL_TIMEOUT_MS = 10000, BI_LLM_TIMEOUT_MS = 20000; const CUSTOM_TEST_TIMEOUT_MS = 8000; // 卡住的请求会一直占用共用的同时请求名额

// ---------- App 连线状态 ----------
let app = { url: "", up: false, at: 0 };
let appProbe = null;
const markApp = (up) => { app = { url: LOCAL_SERVER, up, at: Date.now() }; };

// fresh=true：设定页要即时状态，不用缓存
function isAppUp({ fresh = false } = {}) {
  if (!fresh && app.url === LOCAL_SERVER && Date.now() - app.at < (app.up ? APP_RECHECK_MS : APP_RECHECK_DOWN_MS)) return Promise.resolve(app.up);
  appProbe ??= fetch(`${LOCAL_SERVER}/`, { method: "HEAD", signal: AbortSignal.timeout(APP_PROBE_MS) })
    .then(() => true, () => false) // 任何 HTTP 回应都代表 App 在跑
    .then((up) => { markApp(up); return up; })
    .finally(() => { appProbe = null; });
  return appProbe;
}

// 背景能用的引擎（不含 Chrome 内建）
async function bgEngines(s) {
  const appUp = s.localModel in FTEngine.LOCAL_MODELS && (await isAppUp());
  return FTEngine.chain({ localModel: s.localModel, appUp, customModel: FTOAI.customEndpoint(s)?.model, openaiKey: !!s.openaiKey, openaiModel: s.openaiModel, chromeAvailable: false });
}

// 引擎 → OpenAI 相容 provider profile（local 走 App 自己的协定，不在这里）
const profileOf = (e, s) => (e.id === "custom" ? FTOAI.customEndpoint(s) : FTOAI.openaiEndpoint(s));

async function engineStatus() {
  const s = await getSettings();
  const appUp = await isAppUp({ fresh: true });
  return { appUp, hasKey: !!s.openaiKey, localModel: s.localModel, openaiModel: s.openaiModel, customModel: FTOAI.customEndpoint(s)?.model || "" };
}

// 设定页「測試連線」：GET {base}/models；只从扩展页面呼叫（PRIVILEGED）
async function testCustomEndpoint({ baseUrl, key, model }) {
  const s = await getSettings();
  const url = FTOAI.normalizeBaseUrl(baseUrl ?? s.customBaseUrl);
  if (!url) throw new Error("Base URL 必須是 http:// 或 https:// 開頭的網址");
  const ep = { id: "custom", baseUrl: url, key: (key || s.customKey || "").trim(), model: model ?? s.customModel, promptStyle: "instruct" };
  const models = await listModels(ep, AbortSignal.timeout(CUSTOM_TEST_TIMEOUT_MS));
  return { baseUrl: url, models: models.slice(0, 200) };
}

// errors：链上每个引擎失败的原因（空＝本来就没有可用的引擎）
function noEngineError(errors) {
  const e = new Error(errors.length ? `翻譯失敗：${errors.map(errText).join("；")}` : "本地 App 未連線、沒有自訂端點、也沒有 OpenAI API Key");
  e.noEngine = true;
  return e;
}

// ---------- 本地模型 ----------
// App 走 OpenAI 相容的 /v1/chat/completions（raw profile：只送原文 + source_lang）；旧版 App 的 /v1 回 404 → 退回 /api/ext/translate
//   结果按 LOCAL_SERVER 记住（v1：true/false/undefined＝还不知道），之后不必每次先试 /v1
let appApi = { url: "", v1: undefined };
const appV1 = () => (appApi.url === LOCAL_SERVER ? appApi.v1 : undefined);
const rememberAppV1 = (v1) => { appApi = { url: LOCAL_SERVER, v1 }; };

const localServerTranslate = (text, model, signal, lang) => withLlmSlot(signal, () => localServerTranslateNow(text, model, signal, lang));
async function localServerTranslateNow(text, model, signal, lang) {
  // 暂时停用旧接口（/api/ext/translate）：只走 /v1，旧版 App 直接报错，方便确认新接口
  const out = await appV1Translate(text, model, signal, lang);
  if (out != null) return out;
  throw new Error(LOCAL_SERVER_DOWN + "（App 版本太旧，沒有 /v1：请更新并重新启动）");
  // return appLegacyTranslate(text, model, signal, lang);
}

// 连 App：连线被拒时标记 App 没开（之后的请求直接跳过本地模型，5 s 后再探测）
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

// 回传译文；App 没有 /v1（404）回传 null，由呼叫端退回旧接口
async function appV1Translate(text, model, signal, lang) {
  const ep = FTOAI.appEndpoint(LOCAL_SERVER, model);
  const { url, init } = FTOAI.chatRequest(ep, FTOAI.chatBody(ep, FTOAI.translateMessages(ep, { text, lang })));
  const res = await appFetch(url, init, signal);
  if (res.status === 404) { rememberAppV1(false); console.warn(LOG, "app has no /v1, using legacy /api/ext/translate"); return null; }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error("本地模型：" + FTOAI.errorText(j, res.status));
  rememberAppV1(true);
  return FTOAI.chatText(j);
}

// 【暂时停用】旧接口 /api/ext/translate
// async function appLegacyTranslate(text, model, signal, lang) {
//   const res = await appFetch(`${LOCAL_SERVER}/api/ext/translate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, model, ...(lang && lang !== "en" ? { lang } : {}) }) }, signal);
//   if (res.status === 404) throw new Error(LOCAL_SERVER_DOWN + "（版本太旧：请更新并重新启动）");
//   const j = await res.json().catch(() => ({}));
//   if (!res.ok) throw new Error("本地模型：" + (j.error || res.status));
//   return j.text;
// }

// ---------- OpenAI 相容 profile（自订端点 / OpenAI） ----------
// 单段翻译：依 profile 的 promptStyle 组 messages（instruct＝我们的翻译提示词；raw＝只送原文 + source_lang）
const profileTranslate = (ep, text, lang, signal) => withLlmSlot(signal, async () => {
  const req = FTOAI.translateMessages(ep, { system: FTEnrich.trSystem(lang, FTLang.langName(lang)), text, lang });
  return FTEnrich.cleanTranslation(await chatText(ep, { ...req, maxTokens: FTEnrich.maxTokensFor(text) }, signal));
});

// ---------- 选字卡片 ----------
// 回传 { text, engine }；engine 是显示在卡片上的引擎名称
async function translateCard(text, lang, s, signal) {
  const errors = [];
  for (const e of await bgEngines(s)) {
    try {
      const out = e.id === "local" ? await localServerTranslate(text, e.model, AbortSignal.any([signal, AbortSignal.timeout(CARD_LOCAL_TIMEOUT_MS)]), lang)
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

// ---------- 双语对照：批次翻译（输入字串阵列，输出同长度阵列） ----------
let biCache;
const resetTranslateCache = () => biCache?.map.clear();
function biSystemPrompt(context, langs = []) {
  const other = [...new Set(langs.filter((l) => l && l !== "en"))];
  const src = other.length ? `来源语言：${[...new Set(langs)].map((l) => FTLang.langName(l) || l).join("、").replace("auto", "自动侦测")}（可能混合多种语言，请自动侦测每一条）。` : "";
  return `把使用者给的 JSON 字串阵列逐条翻译成自然流畅的繁体中文（台湾用语）。${src}${context ? "背景：" + context + "。" : ""}
专有名词、人名、程式码保留原文。只输出 JSON：{"t":[与输入同样数量与顺序的译文]}，不要其他文字。`;
}

// instruct：整批一次 JSON；raw：服务端自己套提示词，只能逐条送
async function biViaProfile(ep, items, context, langs) {
  const signal = AbortSignal.timeout(BI_LLM_TIMEOUT_MS);
  if (ep.promptStyle === "raw") return Promise.all(items.map((t, k) => profileTranslate(ep, t, langs[k], signal)));
  // 与划词共用同时请求上限
  const content = await withLlmSlot(null, () => chatText(ep, { json: true,
    messages: [{ role: "system", content: biSystemPrompt(context, langs) }, { role: "user", content: JSON.stringify(items) }] }, signal));
  return parseJson(content)?.t;
}

const biViaLocal = (model, items, langs) => Promise.all(items.map((t, k) => localServerTranslate(t, model, AbortSignal.timeout(BI_LOCAL_TIMEOUT_MS), langs[k])));

// 回传 { out, engine }；engine 为 null 表示全部来自缓存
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
      const arr = e.id === "local" ? await biViaLocal(e.model, items, itemLangs) : await biViaProfile(profileOf(e, s), items, context, itemLangs);
      if (!Array.isArray(arr) || arr.length !== items.length) throw new Error("译文数量不符");
      todo.forEach((i, k) => { out[i] = String(arr[k] || ""); if (out[i]) biCache.set(texts[i], out[i]); });
      return { out: FTZh.localizeZh(out, s), engine: FTEngine.longLabel(e) }; // 缓存存原文，回传前才转台湾用语
    } catch (err) {
      errors.push(err);
      console.warn(LOG, `bilingual translate via ${e.label} failed, trying next:`, errText(err));
    }
  }
  throw noEngineError(errors);
}

// 本地翻译模型保持就绪：service worker 启动、设定改变时请 App 预先载入（App 没开就安静略过）
async function warmLocalModel() {
  const s = await getSettings();
  const m = FTEngine.LOCAL_MODELS[s.localModel];
  if (!m || !(await isAppUp())) return;
  warmApp(m.file)
    .then((st) => console.log(LOG, "local model warm", m.file, st))
    .catch(() => console.warn(LOG, "local model warm failed:", LOCAL_SERVER_DOWN));
}

// 预热：先走 /v1（{model, warm:true}），404 就记住并退回旧接口
async function warmApp(file) {
  const post = (path, body) => fetch(`${LOCAL_SERVER}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const r = await post("/v1/chat/completions", { model: file, warm: true, messages: [] });
  rememberAppV1(r.status !== 404);
  return r.status;
  // 【暂时停用】旧接口预热：return (await post("/api/ext/translate", { model: file, warm: true })).status;
}
