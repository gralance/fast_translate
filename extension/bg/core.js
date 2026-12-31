/* exported LOG, errText, trace, getSettings, hasLlmKey, llmLabel, withTimeout, OFFSCREEN_TIMEOUT_MS, SECTION_TIMEOUT_MS */
const LOG = "[ft:bg]";
/**
 * Message text of an error or value.
 * @returns {string}
 */
const errText = (e) => String(e?.message || e);
/** Records a background trace step. */
const trace = (id, step, extra) => FTTrace.step("bg", id, step, extra);

/**
 * Current settings merged with defaults (empty strings fall back to defaults).
 * @returns {Promise<object>}
 */
async function getSettings() {
  const s = { ...FT_DEFAULTS, ...(await chrome.storage.local.get(FT_DEFAULTS)) };
  for (const k in FT_DEFAULTS)
    if (typeof FT_DEFAULTS[k] === "string" && !s[k] && FT_DEFAULTS[k]) s[k] = FT_DEFAULTS[k];
  return s;
}

/**
 * Tells whether an OpenAI key is set.
 * @returns {boolean}
 */
const hasLlmKey = (s) => !!s.openaiKey;
/**
 * Label of the configured LLM.
 * @returns {string}
 */
const llmLabel = (s) => s.openaiModel;

const OFFSCREEN_TIMEOUT_MS = 4000;
const SECTION_TIMEOUT_MS = 12000;
/**
 * Rejects when the promise takes longer than ms.
 * @param {Promise<any>} promise
 * @param {number} ms
 * @param {string} what label for the error
 * @returns {Promise<any>}
 */
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error(`${what} 超时（${ms} ms）`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
