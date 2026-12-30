// 背景程式共用：日志、设定、逾时、金钥判断（其他 bg/*.js 都依赖这里，最先载入）
/* exported LOG, errText, trace, getSettings, hasLlmKey, llmLabel, withTimeout, OFFSCREEN_TIMEOUT_MS, SECTION_TIMEOUT_MS */
const LOG = "[ft:bg]";
const errText = (e) => String(e?.message || e);
const trace = (id, step, extra) => FTTrace.step("bg", id, step, extra);

async function getSettings() {
  const s = { ...FT_DEFAULTS, ...(await chrome.storage.local.get(FT_DEFAULTS)) };
  // 防呆：空值或无效值一律回到默认
  for (const k in FT_DEFAULTS) if (typeof FT_DEFAULTS[k] === "string" && !s[k] && FT_DEFAULTS[k]) s[k] = FT_DEFAULTS[k];
  if (!["openai", "claude"].includes(s.provider)) s.provider = s.openaiKey ? "openai" : "claude";
  return s;
}

// 目前供应商有没有金钥（决定能否改用大模型）
const hasLlmKey = (s) => !!(s.provider === "claude" ? s.anthropicKey : s.openaiKey);
const llmLabel = (s) => (s.provider === "claude" ? s.claudeModel : s.openaiModel);

const OFFSCREEN_TIMEOUT_MS = 4000;
const SECTION_TIMEOUT_MS = 12000;
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([promise, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${what} 超时（${ms} ms）`)), ms); })]).finally(() => clearTimeout(timer));
}
