(function (g) {
  if (g.FTOAI) return;

  const OPENAI_BASE = "https://api.openai.com/v1";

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
  const openaiEndpoint = (s) => ({
    id: "openai",
    baseUrl: OPENAI_BASE,
    key: s.openaiKey || "",
    model: s.openaiModel,
    promptStyle: "instruct",
  });

  function customEndpoint(s) {
    const baseUrl = normalizeBaseUrl(s.customBaseUrl);
    const model = String(s.customModel || "").trim();
    return baseUrl && model
      ? { id: "custom", baseUrl, key: String(s.customKey || "").trim(), model, promptStyle: "instruct" }
      : null;
  }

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

  const chatRequest = (ep, body, signal) => ({
    url: `${ep.baseUrl}/chat/completions`,
    init: { method: "POST", signal, headers: headers(ep), body: JSON.stringify(body) },
  });
  const modelsRequest = (ep, signal) => ({
    url: `${ep.baseUrl}/models`,
    init: { method: "GET", signal, headers: headers(ep, false) },
  });
  const modelIds = (j) =>
    (Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [])
      .map((m) => m?.id || m?.name)
      .filter(Boolean);
  const errorText = (j, status) =>
    j?.error?.message || (typeof j?.error === "string" ? j.error : "") || String(status ?? "");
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
