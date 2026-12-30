// OpenAI HTTP 呼叫（文字 / JSON）与共用的同时请求上限；翻译引擎链在 bg/translate.js
/* exported openaiPost, openaiChat, httpError, llmText, llmJson, withLlmSlot, isOfflineError */
const { extractJsonObject } = FTUtil;
const noEffortModels = new Set(); // 不接受 reasoning_effort 的 OpenAI 模型（400 后记住）
const supportsEffort = (model) => !noEffortModels.has(model) && /^(gpt-[56]|o\d)/.test(model);

async function httpError(label, res, max = 300) {
  return new Error(`${label} ${res.status}: ${(await res.text()).slice(0, max)}`);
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

const isOfflineError = (e) => !navigator.onLine || /Failed to fetch|NetworkError/i.test(errText(e));

// 同时进行的模型请求上限（预取 + 点击共用；超过就排队，被中止的排队请求直接放弃）
const MAX_CONCURRENT_LLM = 10;
const llmLimiter = FTLimiter.create(MAX_CONCURRENT_LLM);
const withLlmSlot = (signal, fn) => llmLimiter.run(signal, fn);

// 一次非串流的大模型呼叫（区块要整块显示，串流没有好处）；回传文字
const llmText = (s, system, user, opts = {}) => withLlmSlot(opts.signal, () => llmTextNow(s, system, user, opts));
async function llmTextNow(s, system, user, { json = false, maxTokens = 1024, signal } = {}) {
  if (!s.openaiKey) throw new Error("尚未设定 OpenAI API Key（点扩展图标打开设定）");
  const res = await openaiChat(s, { model: s.openaiModel, max_completion_tokens: maxTokens, ...(json ? { response_format: { type: "json_object" } } : {}),
    messages: [{ role: "system", content: system }, { role: "user", content: user }] }, signal);
  return (await res.json()).choices?.[0]?.message?.content || "";
}
const llmJson = async (s, system, user, opts) => extractJsonObject(await llmText(s, system, user, { ...opts, json: true }));
