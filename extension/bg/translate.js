// 翻译引擎链（选字卡片、整页双语、YouTube、PDF 共用）：本地模型（课堂逐字稿 App）→ OpenAI → Chrome 内建
//   Chrome 内建翻译只能在网页 / 扩充页面执行：这里两者都不能用时丢出 noEngine 错误，由呼叫端改用内建翻译
//   App 连线状态有缓存（探测 ≤ 300 ms；连上时每 30 s、没连上时每 5 s 重新判断，请求失败立即标记），App 没开时请求不会等
/* exported LOCAL_SERVER_DOWN, isAppUp, engineStatus, translateCard, biTranslate, warmLocalModel, resetTranslateCache */
const { extractJsonObject: parseJson } = FTUtil;
const LOCAL_SERVER = "http://127.0.0.1:5317";
const LOCAL_SERVER_DOWN = "請先啟動課堂逐字稿 App（npm start）";
const APP_PROBE_MS = 300, APP_RECHECK_MS = 30000, APP_RECHECK_DOWN_MS = 5000; // 没开时探测很便宜（连线立刻被拒），App 开起来几秒内就会用到
const CARD_LOCAL_TIMEOUT_MS = 6000; // 卡片区块上限 12 s：本地模型卡住时还来得及改用 OpenAI
const BI_LOCAL_TIMEOUT_MS = 10000, BI_LLM_TIMEOUT_MS = 20000; // 卡住的请求会一直占用共用的同时请求名额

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
  return FTEngine.chain({ localModel: s.localModel, appUp, openaiKey: !!s.openaiKey, openaiModel: s.openaiModel, chromeAvailable: false });
}

async function engineStatus() {
  const s = await getSettings();
  const appUp = await isAppUp({ fresh: true });
  return { appUp, hasKey: !!s.openaiKey, localModel: s.localModel, openaiModel: s.openaiModel };
}

// errors：链上每个引擎失败的原因（空＝本来就没有可用的引擎）
function noEngineError(errors) {
  const e = new Error(errors.length ? `翻譯失敗：${errors.map(errText).join("；")}` : "本地 App 未連線、也沒有 OpenAI API Key");
  e.noEngine = true;
  return e;
}

// ---------- 本地模型 ----------
const localServerTranslate = (text, model, signal, lang) => withLlmSlot(signal, () => localServerTranslateNow(text, model, signal, lang));
async function localServerTranslateNow(text, model, signal, lang) {
  let res;
  try {
    res = await fetch(`${LOCAL_SERVER}/api/ext/translate`, { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ text, model, ...(lang && lang !== "en" ? { lang } : {}) }) });
  } catch (e) {
    if (signal?.aborted) throw e;
    markApp(false); // 连线被拒：之后的请求直接跳过本地模型，30 s 后再探测
    throw new Error(LOCAL_SERVER_DOWN);
  }
  markApp(true);
  if (res.status === 404) throw new Error(LOCAL_SERVER_DOWN + "（版本太旧：请更新并重新启动）");
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error("本地模型：" + (j.error || res.status));
  return j.text;
}

// ---------- 选字卡片 ----------
// 回传 { text, engine }；engine 是显示在卡片上的引擎名称
async function translateCard(text, lang, s, signal) {
  const errors = [];
  for (const e of await bgEngines(s)) {
    try {
      const out = e.id === "local" ? await localServerTranslate(text, e.model, AbortSignal.any([signal, AbortSignal.timeout(CARD_LOCAL_TIMEOUT_MS)]), lang)
        : FTEnrich.cleanTranslation(await llmText(s, FTEnrich.trSystem(lang, FTLang.langName(lang)), text, { signal, maxTokens: FTEnrich.maxTokensFor(text) }));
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

async function biViaOpenAI(s, items, context, langs) {
  // 与划词共用同时请求上限
  const content = await withLlmSlot(null, async () => {
    const res = await openaiChat(s, { model: s.openaiModel, response_format: { type: "json_object" },
      messages: [{ role: "system", content: biSystemPrompt(context, langs) }, { role: "user", content: JSON.stringify(items) }] }, AbortSignal.timeout(BI_LLM_TIMEOUT_MS));
    return (await res.json()).choices?.[0]?.message?.content;
  });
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
      const arr = e.id === "local" ? await biViaLocal(e.model, items, itemLangs) : await biViaOpenAI(s, items, context, itemLangs);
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
  fetch(`${LOCAL_SERVER}/api/ext/translate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: m.file, warm: true }) })
    .then((r) => console.log(LOG, "local model warm", m.file, r.status))
    .catch(() => console.warn(LOG, "local model warm failed:", LOCAL_SERVER_DOWN));
}
