(function (g) {
  if (g.FTOAI) return;

  const OPENAI_BASE = "https://api.openai.com/v1";

  /**
   * Normalizes an OpenAI-compatible base URL (http/https, no trailing slash).
   * @param {string} raw
   * @returns {string|null}
   */
  function normalizeBaseUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return null;
    let u;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    return (u.origin + u.pathname).replace(/\/+$/, "");
  }

  const PROMPT_STYLES = Object.freeze(["instruct", "raw"]);
  /**
   * OpenAI endpoint profile from settings.
   * @param {object} s settings
   * @returns {object}
   */
  const openaiEndpoint = (s) => ({
    id: "openai",
    baseUrl: OPENAI_BASE,
    key: s.openaiKey || "",
    model: s.openaiModel,
    promptStyle: "instruct",
  });

  /**
   * Custom OpenAI-compatible endpoint profile, or null when not configured.
   * @param {object} s settings
   * @returns {object|null}
   */
  function customEndpoint(s) {
    const baseUrl = normalizeBaseUrl(s.customBaseUrl);
    const model = String(s.customModel || "").trim();
    return baseUrl && model
      ? { id: "custom", baseUrl, key: String(s.customKey || "").trim(), model, promptStyle: "instruct" }
      : null;
  }

  /**
   * Endpoint profile for the local lecture App's /v1 API.
   * @param {string} server App origin
   * @param {string} model
   * @returns {object}
   */
  const appEndpoint = (server, model) => ({
    id: "app",
    baseUrl: `${server}/v1`,
    key: "",
    model,
    promptStyle: "raw",
  });

  const headers = (ep, json = true) => ({
    ...(json ? { "content-type": "application/json" } : {}),
    ...(ep.key ? { authorization: `Bearer ${ep.key}` } : {}),
  });

  /**
   * Chat messages for a translation request in the endpoint's prompt style.
   * @param {object} ep endpoint profile
   * @param {{system: string, text: string, lang?: string}} req
   * @returns {{messages: object[], sourceLang?: string}}
   */
  function translateMessages(ep, { system, text, lang }) {
    if (ep.promptStyle === "raw")
      return {
        messages: [{ role: "user", content: text }],
        ...(lang && lang !== "auto" ? { sourceLang: lang } : {}),
      };
    return {
      messages: [
        { role: "system", content: system },
        { role: "user", content: text },
      ],
    };
  }

  /**
   * Request body for /chat/completions, adding OpenAI-only options when supported.
   * @param {object} ep endpoint profile
   * @param {{messages: object[], maxTokens?: number, json?: boolean, effort?: boolean, sourceLang?: string}} req
   * @returns {object}
   */
  function chatBody(ep, { messages, maxTokens, json = false, effort = false, sourceLang }) {
    const body = { model: ep.model, messages };
    if (ep.promptStyle === "raw" && sourceLang) body.source_lang = sourceLang;
    if (ep.id === "openai") {
      if (maxTokens) body.max_completion_tokens = maxTokens;
      if (json) body.response_format = { type: "json_object" };
      if (effort) body.reasoning_effort = "none";
    } else {
      if (maxTokens) body.max_tokens = maxTokens;
      body.stream = false;
    }
    return body;
  }

  /**
   * fetch() arguments for a chat completion.
   * @returns {{url: string, init: RequestInit}}
   */
  const chatRequest = (ep, body, signal) => ({
    url: `${ep.baseUrl}/chat/completions`,
    init: { method: "POST", signal, headers: headers(ep), body: JSON.stringify(body) },
  });
  /**
   * fetch() arguments for listing models.
   * @returns {{url: string, init: RequestInit}}
   */
  const modelsRequest = (ep, signal) => ({
    url: `${ep.baseUrl}/models`,
    init: { method: "GET", signal, headers: headers(ep, false) },
  });
  /**
   * Model ids from a /models response (OpenAI or Ollama shape).
   * @param {object} j
   * @returns {string[]}
   */
  const modelIds = (j) =>
    (Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [])
      .map((m) => m?.id || m?.name)
      .filter(Boolean);
  /**
   * Error message from an OpenAI-style or plain error body.
   * @param {object} j
   * @param {number} [status]
   * @returns {string}
   */
  const errorText = (j, status) =>
    j?.error?.message || (typeof j?.error === "string" ? j.error : "") || String(status ?? "");
  /**
   * Assistant text from a chat completion, without a leading <think> block.
   * @param {object} j
   * @returns {string}
   */
  const chatText = (j) =>
    String(j?.choices?.[0]?.message?.content || "").replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "");

  g.FTOAI = Object.freeze({
    OPENAI_BASE,
    PROMPT_STYLES,
    normalizeBaseUrl,
    translateMessages,
    openaiEndpoint,
    customEndpoint,
    appEndpoint,
    errorText,
    chatBody,
    chatRequest,
    modelsRequest,
    modelIds,
    chatText,
  });
})(typeof self !== "undefined" ? self : globalThis);
