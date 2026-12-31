// OpenAI 相容 HTTP 呼叫（文字 / JSON）与共用的同时请求上限；翻译引擎链在 bg/translate.js
//   同一个 chat/completions 用户端给所有 provider profile 用（OpenAI、自订端点…）；profile 由 FTOAI 组成（lib/oaclient.js）
/* exported openaiPost, chatCompletion, chatText, listModels, httpError, llmText, llmJson, withLlmSlot, isOfflineError */
const { extractJsonObject } = FTUtil;
const noEffortModels = new Set(); // 不接受 reasoning_effort 的 OpenAI 模型（400 后记住）
const supportsEffort = (ep) => ep.id === "openai" && !noEffortModels.has(ep.model) && /^(gpt-[56]|o\d)/.test(ep.model);
const epName = (ep) => (ep.id === "openai" ? "OpenAI API" : `自訂端點 ${ep.model}`);

async function httpError(label, res, max = 300) {
  return new Error(`${label} ${res.status}: ${(await res.text()).slice(0, max)}`);
}

// OpenAI 专用的其他 API（语音、Realtime、跟读评分）
function openaiPost(path, s, body, signal) {
  return fetch(`${FTOAI.OPENAI_BASE}/${path}`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` },
    body: JSON.stringify(body),
  });
}

const postChat = (ep, body, signal) => { const { url, init } = FTOAI.chatRequest(ep, body, signal); return fetch(url, init); };

// chat/completions（任一 profile）；速度优先：OpenAI 推理模型送 reasoning_effort=none，模型不支持（400）就记住并重送
//   req：{ messages, maxTokens?, json?, sourceLang? }；回传 Response
async function chatCompletion(ep, req, signal) {
  const effort = supportsEffort(ep);
  let res = await postChat(ep, FTOAI.chatBody(ep, { ...req, effort }), signal);
  if (res.status === 400 && effort) {
    noEffortModels.add(ep.model);
    res = await postChat(ep, FTOAI.chatBody(ep, req), signal);
  }
  if (!res.ok) throw await httpError(epName(ep), res);
  return res;
}
const chatText = async (ep, req, signal) => FTOAI.chatText(await (await chatCompletion(ep, req, signal)).json());

// 测试连线：GET {base}/models → 模型 id 阵列
async function listModels(ep, signal) {
  const { url, init } = FTOAI.modelsRequest(ep, signal);
  const res = await fetch(url, init);
  if (!res.ok) throw await httpError(epName(ep), res, 200);
  return FTOAI.modelIds(await res.json().catch(() => ({})));
}

const isOfflineError = (e) => !navigator.onLine || /Failed to fetch|NetworkError/i.test(errText(e));

// 同时进行的模型请求上限（预取 + 点击共用；超过就排队，被中止的排队请求直接放弃）
const MAX_CONCURRENT_LLM = 10;
const llmLimiter = FTLimiter.create(MAX_CONCURRENT_LLM);
const withLlmSlot = (signal, fn) => llmLimiter.run(signal, fn);

// 一次非串流的大模型呼叫（区块要整块显示，串流没有好处）；回传文字。opts.ep：指定 profile（预设 OpenAI）
const llmText = (s, system, user, opts = {}) => withLlmSlot(opts.signal, () => llmTextNow(s, system, user, opts));
async function llmTextNow(s, system, user, { json = false, maxTokens = 1024, signal, ep } = {}) {
  ep ??= FTOAI.openaiEndpoint(s);
  if (ep.id === "openai" && !ep.key) throw new Error("尚未设定 OpenAI API Key（点扩展图标打开设定）");
  return chatText(ep, { json, maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }] }, signal);
}
const llmJson = async (s, system, user, opts) => extractJsonObject(await llmText(s, system, user, { ...opts, json: true }));
