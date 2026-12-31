// FTOAI：OpenAI 相容 chat/completions 用户端的纯函数部分（background 与单元测试共用）
//   provider profile = { id, baseUrl, key?, model, promptStyle }：OpenAI 与自订端点（Ollama、LM Studio、llama-server、vLLM、OpenRouter、Groq…）同一套协定
//   OpenAI 专属参数（reasoning_effort、max_completion_tokens、response_format）只送给 OpenAI；自订端点送最通用的写法
(function (g) {
  if (g.FTOAI) return;

  const OPENAI_BASE = "https://api.openai.com/v1";

  /** 使用者输入的 base URL → 正规化（去掉结尾斜线）；不是 http / https 就回传 null */
  function normalizeBaseUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return null;
    let u;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password) return null; // 帐密不该放在网址里（会出现在日志）
    return (u.origin + u.pathname).replace(/\/+$/, "");
  }

  //   promptStyle："instruct"＝送我们自己的翻译提示词（OpenAI、一般自订端点）；
  //                "raw"＝user 讯息只放原文 + body.source_lang，由服务端自己套提示词（之后课堂逐字稿 App 的 /v1 用）
  const PROMPT_STYLES = Object.freeze(["instruct", "raw"]);
  const openaiEndpoint = (s) => ({ id: "openai", baseUrl: OPENAI_BASE, key: s.openaiKey || "", model: s.openaiModel, promptStyle: "instruct" });

  /** 设定 → 自订端点；base URL 无效或没有模型名称就回传 null（引擎链跳过） */
  function customEndpoint(s) {
    const baseUrl = normalizeBaseUrl(s.customBaseUrl);
    const model = String(s.customModel || "").trim();
    return baseUrl && model ? { id: "custom", baseUrl, key: String(s.customKey || "").trim(), model, promptStyle: "instruct" } : null;
  }

  /** 课堂逐字稿 App 的 /v1（raw：App 自己套 HY-MT 提示词；model＝本地模型档名） */
  const appEndpoint = (server, model) => ({ id: "app", baseUrl: `${server}/v1`, key: "", model, promptStyle: "raw" });

  const headers = (ep, json = true) => ({ ...(json ? { "content-type": "application/json" } : {}), ...(ep.key ? { authorization: `Bearer ${ep.key}` } : {}) });

  /**
   * 翻译请求的 messages（依 promptStyle）：instruct＝system 提示词 + 原文；raw＝只有原文（服务端套提示词）
   * @returns {{ messages: object[], sourceLang?: string }}
   */
  function translateMessages(ep, { system, text, lang }) {
    if (ep.promptStyle === "raw") return { messages: [{ role: "user", content: text }], ...(lang && lang !== "auto" ? { sourceLang: lang } : {}) };
    return { messages: [{ role: "system", content: system }, { role: "user", content: text }] };
  }

  /**
   * 送出前依端点调整 body（纯函数）。
   * @param {{id:string, model:string, promptStyle?:string}} ep
   * @param {{ messages: object[], maxTokens?: number, json?: boolean, effort?: boolean, sourceLang?: string }} req  effort：要不要送 reasoning_effort=none（只有 OpenAI）
   */
  function chatBody(ep, { messages, maxTokens, json = false, effort = false, sourceLang }) {
    const body = { model: ep.model, messages };
    if (ep.promptStyle === "raw" && sourceLang) body.source_lang = sourceLang;
    if (ep.id === "openai") {
      if (maxTokens) body.max_completion_tokens = maxTokens;
      if (json) body.response_format = { type: "json_object" };
      if (effort) body.reasoning_effort = "none";
    } else {
      // 通用写法：max_tokens；不送 response_format（LM Studio 等只接受 json_schema），提示词本身要求只输出 JSON
      if (maxTokens) body.max_tokens = maxTokens;
      body.stream = false;
    }
    return body;
  }

  /** chat/completions 请求（url + fetch init） */
  const chatRequest = (ep, body, signal) => ({ url: `${ep.baseUrl}/chat/completions`, init: { method: "POST", signal, headers: headers(ep), body: JSON.stringify(body) } });
  /** GET {base}/models（测试连线） */
  const modelsRequest = (ep, signal) => ({ url: `${ep.baseUrl}/models`, init: { method: "GET", signal, headers: headers(ep, false) } });
  /** /models 回应 → 模型 id 阵列（OpenAI 格式 {data:[{id}]}；Ollama 原生 {models:[{name}]} 也接受） */
  const modelIds = (j) => (Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : []).map((m) => m?.id || m?.name).filter(Boolean);
  /** 错误回应 → 讯息（OpenAI 格式 {error:{message}}；也接受 {error:"…"}） */
  const errorText = (j, status) => j?.error?.message || (typeof j?.error === "string" ? j.error : "") || String(status ?? "");
  /** chat/completions 回应 → 文字 */
  //   推理型的开源模型（Qwen3、DeepSeek-R1…）可能把思考过程包在 <think>…</think> 里：去掉
  const chatText = (j) => String(j?.choices?.[0]?.message?.content || "").replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "");

  g.FTOAI = Object.freeze({ OPENAI_BASE, PROMPT_STYLES, normalizeBaseUrl, translateMessages, openaiEndpoint, customEndpoint, appEndpoint, errorText, chatBody, chatRequest, modelsRequest, modelIds, chatText });
})(typeof self !== "undefined" ? self : globalThis);
