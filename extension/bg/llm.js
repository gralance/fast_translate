/* exported openaiPost, chatCompletion, chatText, listModels, httpError, llmText, llmJson, withLlmSlot, isOfflineError */
const { extractJsonObject } = FTUtil;
const noEffortModels = new Set();
const supportsEffort = (ep) =>
  ep.id === "openai" && !noEffortModels.has(ep.model) && /^(gpt-[56]|o\d)/.test(ep.model);
const epName = (ep) => (ep.id === "openai" ? "OpenAI API" : `自訂端點 ${ep.model}`);

/**
 * Error with the HTTP status and the start of the body.
 * @returns {Promise<Error>}
 */
async function httpError(label, res, max = 300) {
  return new Error(`${label} ${res.status}: ${(await res.text()).slice(0, max)}`);
}

/**
 * POSTs JSON to the OpenAI API.
 * @param {string} path e.g. "audio/speech"
 * @param {object} s settings
 * @param {object} body
 * @param {AbortSignal} [signal]
 * @returns {Promise<Response>}
 */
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

/**
 * Chat completion on an endpoint; retries without reasoning effort if rejected.
 * @param {object} ep endpoint profile
 * @param {object} req see FTOAI.chatBody
 * @param {AbortSignal} [signal]
 * @returns {Promise<Response>}
 */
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
/**
 * Assistant text of a chat completion.
 * @returns {Promise<string>}
 */
const chatText = async (ep, req, signal) =>
  FTOAI.chatText(await (await chatCompletion(ep, req, signal)).json());

/**
 * Model ids served by an endpoint.
 * @returns {Promise<string[]>}
 */
async function listModels(ep, signal) {
  const { url, init } = FTOAI.modelsRequest(ep, signal);
  const res = await fetch(url, init);
  if (!res.ok) throw await httpError(epName(ep), res, 200);
  return FTOAI.modelIds(await res.json().catch(() => ({})));
}

/**
 * Tells whether an error means the browser is offline.
 * @returns {boolean}
 */
const isOfflineError = (e) => !navigator.onLine || /Failed to fetch|NetworkError/i.test(errText(e));

const MAX_CONCURRENT_LLM = 10;
const llmLimiter = FTLimiter.create(MAX_CONCURRENT_LLM);
/** Runs fn within the LLM concurrency limit. */
const withLlmSlot = (signal, fn) => llmLimiter.run(signal, fn);

/**
 * Asks the OpenAI LLM (or opts.ep) and returns the text.
 * @param {object} s settings
 * @param {string} system
 * @param {string} user
 * @param {{json?: boolean, maxTokens?: number, signal?: AbortSignal, ep?: object}} [opts]
 * @returns {Promise<string>}
 */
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
/**
 * Like llmText but parses a JSON object from the reply.
 * @returns {Promise<object|null>}
 */
const llmJson = async (s, system, user, opts) =>
  extractJsonObject(await llmText(s, system, user, { ...opts, json: true }));
