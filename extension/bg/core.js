/* exported LOG, errText, trace, getSettings, hasLlmKey, llmLabel, withTimeout, OFFSCREEN_TIMEOUT_MS, SECTION_TIMEOUT_MS */
const LOG = "[ft:bg]";
const errText = (e) => String(e?.message || e);
const trace = (id, step, extra) => FTTrace.step("bg", id, step, extra);

async function getSettings() {
  const s = { ...FT_DEFAULTS, ...(await chrome.storage.local.get(FT_DEFAULTS)) };
  for (const k in FT_DEFAULTS)
    if (typeof FT_DEFAULTS[k] === "string" && !s[k] && FT_DEFAULTS[k]) s[k] = FT_DEFAULTS[k];
  return s;
}

const hasLlmKey = (s) => !!s.openaiKey;
const llmLabel = (s) => s.openaiModel;

const OFFSCREEN_TIMEOUT_MS = 4000;
const SECTION_TIMEOUT_MS = 12000;
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error(`${what} 超时（${ms} ms）`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
