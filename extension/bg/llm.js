// 大模型 / 本地模型 HTTP 呼叫：Claude、OpenAI、课堂逐字稿 App（选用）；双语对照的批次翻译
/* exported ANTHROPIC_VERSION, openaiPost, httpError, llmText, llmJson, localServerTranslate, warmLocalModel, biTranslate, LOCAL_MODELS, LOCAL_SERVER_DOWN, isOfflineError, PROVIDER_ORIGINS */
const { extractJsonObject } = FTUtil;
const ANTHROPIC_VERSION = "2026-10-21";
const noEffortModels = new Set(); // 不接受 reasoning_effort 的 OpenAI 模型（400 后记住）
const supportsEffort = (model) => !noEffortModels.has(model) && /^(gpt-[56]|o\d)/.test(model);

async function httpError(label, res, max = 300) {
  return new Error(`${label} ${res.status}: ${(await res.text()).slice(0, max)}`);
}

function claudeFetch(s, body, signal) {
  return fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      "x-api-key": s.anthropicKey,
      "anthropic-version": ANTHROPIC_VERSION,
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(body),
  });
}

function openaiPost(path, s, body, signal) {
  return fetch(`https://api.openai.com/v1/${path}`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` },
    body: JSON.stringify(body),
  });
}

// chat/completions；速度优先：推理模型送 reasoning_effort=none，模型不支持（400）就记住并重送
async function openaiChat(s, body, signal) {
  if (supportsEffort(body.model)) body = { ...body, reasoning_effort: "none" };
  let res = await openaiPost("chat/completions", s, body, signal);
  if (res.status === 400 && body.reasoning_effort) {
    noEffortModels.add(body.model);
    const { reasoning_effort, ...rest } = body;
    res = await openaiPost("chat/completions", s, rest, signal);
  }
  if (!res.ok) throw await httpError("OpenAI API", res);
  return res;
}

const LOCAL_SERVER = "http://127.0.0.1:5317";
const LOCAL_MODELS = { "local-1.8b": "HY-MT1.5-1.8B-Q8_0.gguf", "local-7b": "Hunyuan-MT-7B.Q4_K_M.gguf" };
const LOCAL_SERVER_DOWN = "請先啟動課堂逐字稿 App（npm start）";
const isOfflineError = (e) => !navigator.onLine || /Failed to fetch|NetworkError/i.test(errText(e));

// 同时进行的模型请求上限（预取 + 点击共用；超过就排队，被中止的排队请求直接放弃）
const MAX_CONCURRENT_LLM = 10;
const llmLimiter = FTLimiter.create(MAX_CONCURRENT_LLM);
const withLlmSlot = (signal, fn) => llmLimiter.run(signal, fn);

// 一次非串流的大模型呼叫（区块要整块显示，串流没有好处）；回传文字
const llmText = (s, system, user, opts = {}) => withLlmSlot(opts.signal, () => llmTextNow(s, system, user, opts));
async function llmTextNow(s, system, user, { json = false, maxTokens = 1024, signal } = {}) {
  if (s.provider === "claude") {
    if (!s.anthropicKey) throw new Error("尚未设定 Anthropic API Key（点扩展图标打开设定）");
    const res = await claudeFetch(s, { model: s.claudeModel, max_tokens: maxTokens, thinking: { type: "disabled" }, output_config: { effort: "low" },
      system, messages: [{ role: "user", content: user }] }, signal);
    if (!res.ok) throw await httpError("Claude API", res);
    return (await res.json()).content?.map((c) => c.text || "").join("") || "";
  }
  if (!s.openaiKey) throw new Error("尚未设定 OpenAI API Key（点扩展图标打开设定）");
  const res = await openaiChat(s, { model: s.openaiModel, max_completion_tokens: maxTokens, ...(json ? { response_format: { type: "json_object" } } : {}),
    messages: [{ role: "system", content: system }, { role: "user", content: user }] }, signal);
  return (await res.json()).choices?.[0]?.message?.content || "";
}
const llmJson = async (s, system, user, opts) => extractJsonObject(await llmText(s, system, user, { ...opts, json: true }));

const localServerTranslate = (text, model, signal, lang) => withLlmSlot(signal, () => localServerTranslateNow(text, model, signal, lang));
async function localServerTranslateNow(text, model, signal, lang) {
  let res;
  try {
    res = await fetch(`${LOCAL_SERVER}/api/ext/translate`, { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ text, model, ...(lang && lang !== "en" ? { lang } : {}) }) });
  } catch (e) { if (signal?.aborted) throw e; throw new Error(LOCAL_SERVER_DOWN); }
  if (res.status === 404) throw new Error(LOCAL_SERVER_DOWN + "（版本太旧：请更新并重新启动）");
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error("本地模型：" + (j.error || res.status));
  return j.text;
}


// =====================================================================
// 双语对照：大模型批次翻译（输入字串阵列，输出同长度阵列）
// =====================================================================
let biCache;
function biSystemPrompt(context, langs = []) {
  const other = [...new Set(langs.filter((l) => l && l !== "en"))];
  const src = other.length ? `来源语言：${[...new Set(langs)].map((l) => FTLang.langName(l) || l).join("、").replace("auto", "自动侦测")}（可能混合多种语言，请自动侦测每一条）。` : "";
  return `把使用者给的 JSON 字串阵列逐条翻译成自然流畅的繁体中文（台湾用语）。${src}${context ? "背景：" + context + "。" : ""}
专有名词、人名、程式码保留原文。只输出 JSON：{"t":[与输入同样数量与顺序的译文]}，不要其他文字。`;
}

// 双语请求必须有时间上限：卡住的请求会一直占用共用的同时请求名额（划词卡片也会被拖住）
const BI_LOCAL_TIMEOUT_MS = 10000, BI_LLM_TIMEOUT_MS = 20000;
async function biTranslateViaLLM(s, items, context, langs, signal) {
  const sys = biSystemPrompt(context, langs);
  const user = JSON.stringify(items);
  if (s.provider === "claude" && s.anthropicKey) {
    const res = await claudeFetch(s, { model: s.claudeModel, max_tokens: 8192, thinking: { type: "disabled" }, system: sys, messages: [{ role: "user", content: user }] }, signal);
    if (!res.ok) throw await httpError("Claude API", res, 200);
    return (await res.json()).content?.map((c) => c.text || "").join("");
  }
  if (!s.openaiKey) throw new Error("没有可用的 API Key");
  const res = await openaiChat(s, { model: s.openaiModel, response_format: { type: "json_object" },
    messages: [{ role: "system", content: sys }, { role: "user", content: user }] }, signal);
  return (await res.json()).choices?.[0]?.message?.content;
}

// local=true：内建翻译不可用时的后备——划词翻译设成本地模型就用本地模型（逐段），失败且有 key 再用大模型
async function biTranslate(texts, context = "", langs = [], local = false) {
  biCache ??= new FTUtil.LRU(3000);
  const out = texts.map((t) => biCache.get(t));
  const todo = texts.map((_, i) => i).filter((i) => out[i] == null);
  if (!todo.length) return FTZh.localizeZh(out, await getSettings());
  const items = todo.map((i) => texts[i]);
  const itemLangs = todo.map((i) => langs?.[i] || "");
  const s = await getSettings();
  let arr = null;
  const model = local && LOCAL_MODELS[s.trEngine];
  if (model) {
    try { arr = await Promise.all(items.map((t, k) => localServerTranslate(t, model, AbortSignal.timeout(BI_LOCAL_TIMEOUT_MS), itemLangs[k]))); }
    catch (e) { if (!hasLlmKey(s)) throw e; console.warn(LOG, "bi local translate failed, using LLM:", errText(e)); }
  }
  if (!arr) {
    const content = await withLlmSlot(null, () => biTranslateViaLLM(s, items, context, itemLangs, AbortSignal.timeout(BI_LLM_TIMEOUT_MS))); // 与划词共用同时请求上限
    arr = extractJsonObject(content)?.t;
  }
  if (!Array.isArray(arr) || arr.length !== items.length) throw new Error("大模型译文数量不符");
  todo.forEach((i, k) => { out[i] = String(arr[k] || ""); if (out[i]) biCache.set(texts[i], out[i]); });
  return FTZh.localizeZh(out, s); // 缓存存原文，回传前才转台湾用语
}

// 本地翻译模型保持就绪：service worker 启动、设定改变时请 App 预先载入
async function warmLocalModel() {
  const s = await getSettings();
  const model = LOCAL_MODELS[s.trEngine];
  if (!model) return;
  fetch(`${LOCAL_SERVER}/api/ext/translate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, warm: true }) })
    .then((r) => console.log(LOG, "local model warm", model, r.status))
    .catch(() => console.warn(LOG, "local model warm failed:", LOCAL_SERVER_DOWN));
}
