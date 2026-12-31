/* exported openaiPost, chatCompletion, chatText, listModels, httpError, llmText, llmJson, withLlmSlot, isOfflineError */
const { extractJsonObject } = FTUtil;
const noEffortModels = new Set();
const supportsEffort = (ep) =>
  ep.id === "openai" && !noEffortModels.has(ep.model) && /^(gpt-[56]|o\d)/.test(ep.model);
const epName = (ep) => (ep.id === "openai" ? "OpenAI API" : `自訂端點 ${ep.model}`);

async function httpError(label, res, max = 300) {
  return new Error(`${label} ${res.status}: ${(await res.text()).slice(0, max)}`);
}

function openaiPost(path, s, body, signal) {
  return fetch(`${FTOAI.OPENAI_BASE}/${path}`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` },
    body: JSON.stringify(body),
  });
}

const postChat = (ep, body, signal) => {
  const { url, init } = FTOAI.chatRequest(ep, body, signal);
  return fetch(url, init);
};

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
const chatText = async (ep, req, signal) =>
  FTOAI.chatText(await (await chatCompletion(ep, req, signal)).json());

async function listModels(ep, signal) {
  const { url, init } = FTOAI.modelsRequest(ep, signal);
  const res = await fetch(url, init);
  if (!res.ok) throw await httpError(epName(ep), res, 200);
  return FTOAI.modelIds(await res.json().catch(() => ({})));
}

const isOfflineError = (e) => !navigator.onLine || /Failed to fetch|NetworkError/i.test(errText(e));

const MAX_CONCURRENT_LLM = 10;
const llmLimiter = FTLimiter.create(MAX_CONCURRENT_LLM);
const withLlmSlot = (signal, fn) => llmLimiter.run(signal, fn);

const llmText = (s, system, user, opts = {}) =>
  withLlmSlot(opts.signal, () => llmTextNow(s, system, user, opts));
async function llmTextNow(s, system, user, { json = false, maxTokens = 1024, signal, ep } = {}) {
  ep ??= FTOAI.openaiEndpoint(s);
  if (ep.id === "openai" && !ep.key) throw new Error("尚未设定 OpenAI API Key（点扩展图标打开设定）");
  return chatText(
    ep,
    {
      json,
      maxTokens,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    },
    signal,
  );
}
const llmJson = async (s, system, user, opts) =>
  extractJsonObject(await llmText(s, system, user, { ...opts, json: true }));
