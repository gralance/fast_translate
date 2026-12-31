const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

globalThis.self ??= globalThis;
require(path.join(__dirname, "../extension/lib/oaclient.js"));
const O = globalThis.FTOAI;

test("normalizeBaseUrl: http/https only, trailing slash removed, credentials rejected", () => {
  assert.strictEqual(O.normalizeBaseUrl(" http://localhost:11434/v1/ "), "http://localhost:11434/v1");
  assert.strictEqual(O.normalizeBaseUrl("https://openrouter.ai/api/v1"), "https://openrouter.ai/api/v1");
  for (const bad of [
    "",
    "localhost:1234/v1",
    "ftp://x/v1",
    "javascript:alert(1)",
    "file:///etc",
    "http://u:p@host/v1",
    "not a url",
  ])
    assert.strictEqual(O.normalizeBaseUrl(bad), null, bad);
});

test("customEndpoint: needs both a valid URL and a model; key optional", () => {
  assert.strictEqual(O.customEndpoint({ customBaseUrl: "http://localhost:1234/v1", customModel: "" }), null);
  assert.strictEqual(O.customEndpoint({ customBaseUrl: "ftp://x", customModel: "m" }), null);
  assert.deepStrictEqual(
    O.customEndpoint({ customBaseUrl: "http://localhost:1234/v1/", customModel: " m ", customKey: "" }),
    { id: "custom", baseUrl: "http://localhost:1234/v1", key: "", model: "m", promptStyle: "instruct" },
  );
  assert.deepStrictEqual(O.openaiEndpoint({ openaiKey: "sk-x", openaiModel: "gpt-6-luna" }), {
    id: "openai",
    baseUrl: "https://api.openai.com/v1",
    key: "sk-x",
    model: "gpt-6-luna",
    promptStyle: "instruct",
  });
});

test("chatBody: OpenAI-only params go to OpenAI only", () => {
  const messages = [{ role: "user", content: "hi" }];
  const oa = O.chatBody(
    { id: "openai", model: "gpt-6-luna" },
    { messages, maxTokens: 50, json: true, effort: true },
  );
  assert.deepStrictEqual(oa, {
    model: "gpt-6-luna",
    messages,
    max_completion_tokens: 50,
    response_format: { type: "json_object" },
    reasoning_effort: "none",
  });
  const cu = O.chatBody(
    { id: "custom", model: "qwen", promptStyle: "instruct" },
    { messages, maxTokens: 50, json: true, effort: true },
  );
  assert.deepStrictEqual(cu, { model: "qwen", messages, max_tokens: 50, stream: false });
});

test("requests: URL from baseUrl, Authorization only with a key", () => {
  const noKey = O.chatRequest({ baseUrl: "http://localhost:11434/v1", key: "" }, { a: 1 });
  assert.strictEqual(noKey.url, "http://localhost:11434/v1/chat/completions");
  assert.strictEqual(noKey.init.method, "POST");
  assert.ok(!("authorization" in noKey.init.headers));
  const m = O.modelsRequest({ baseUrl: "https://api.groq.com/openai/v1", key: "gsk_x" });
  assert.deepStrictEqual(
    [m.url, m.init.method, m.init.headers.authorization],
    ["https://api.groq.com/openai/v1/models", "GET", "Bearer gsk_x"],
  );
});

test("promptStyle: instruct sends our system prompt; raw sends only the text + source_lang", () => {
  const ins = O.translateMessages({ promptStyle: "instruct" }, { system: "SYS", text: "Hello", lang: "ja" });
  assert.deepStrictEqual(ins, {
    messages: [
      { role: "system", content: "SYS" },
      { role: "user", content: "Hello" },
    ],
  });
  const raw = O.translateMessages({ promptStyle: "raw" }, { system: "SYS", text: "こんにちは", lang: "ja" });
  assert.deepStrictEqual(raw, { messages: [{ role: "user", content: "こんにちは" }], sourceLang: "ja" });
  const ep = { id: "app", model: "hy-mt", promptStyle: "raw" };
  assert.strictEqual(O.chatBody(ep, raw).source_lang, "ja");
  assert.ok(
    !("source_lang" in O.chatBody({ id: "custom", model: "m", promptStyle: "instruct" }, { ...raw })),
  );
});

test("response parsing: model ids (OpenAI and Ollama shapes) and <think> stripped", () => {
  assert.deepStrictEqual(O.modelIds({ data: [{ id: "a" }, { id: "b" }] }), ["a", "b"]);
  assert.deepStrictEqual(O.modelIds({ models: [{ name: "qwen2.5:7b" }] }), ["qwen2.5:7b"]);
  assert.deepStrictEqual(O.modelIds(null), []);
  assert.strictEqual(O.chatText({ choices: [{ message: { content: "<think>hmm</think>\n你好" } }] }), "你好");
  assert.strictEqual(O.chatText({}), "");
});

test("app profile: raw /v1 request carries only the text, source_lang and the local model file", () => {
  const ep = O.appEndpoint("http://127.0.0.1:5317", "HY-MT1.5-1.8B-Q8_0.gguf");
  assert.deepStrictEqual(ep, {
    id: "app",
    baseUrl: "http://127.0.0.1:5317/v1",
    key: "",
    model: "HY-MT1.5-1.8B-Q8_0.gguf",
    promptStyle: "raw",
  });
  const body = O.chatBody(ep, O.translateMessages(ep, { text: "Hola", lang: "es" }));
  assert.deepStrictEqual(body, {
    model: "HY-MT1.5-1.8B-Q8_0.gguf",
    messages: [{ role: "user", content: "Hola" }],
    source_lang: "es",
    stream: false,
  });
  const { url, init } = O.chatRequest(ep, body);
  assert.strictEqual(url, "http://127.0.0.1:5317/v1/chat/completions");
  assert.ok(!("authorization" in init.headers));
});

test("errorText: OpenAI {error:{message}}, legacy {error:string}, else status", () => {
  assert.strictEqual(O.errorText({ error: { message: "model not loaded" } }, 500), "model not loaded");
  assert.strictEqual(O.errorText({ error: "boom" }, 500), "boom");
  assert.strictEqual(O.errorText({}, 503), "503");
});
