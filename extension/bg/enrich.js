/* exported ensureDict, sectionCache, inflight, startEnrich, warmUp, handlePrefetch, cancelPrefetch, handleEnrich, enrichStatus, clearEnrichJobs */
const {
  LINK_SYSTEM,
  PICK_SYSTEM,
  GLOSS_SYSTEM,
  linkPrompt,
  mergeLinking,
  vocabFromLocal,
  needsPick,
  pickPrompt,
  glossPrompt,
  applyPicks,
  parseLinking,
} = FTEnrich;
const sectionCache = new FTUtil.LRU(600);
const inflight = new Map();
let lastEnrich = null;

function engineOf(section, s) {
  if (section === "tr") {
    const c = FTOAI.customEndpoint(s);
    return `${s.localModel}:${c ? c.baseUrl + "|" + c.model : ""}:${s.openaiKey ? llmLabel(s) : ""}`;
  }
  if (section === "link") return useLlmLink(s) ? llmLabel(s) : "rules";
  if (section === "vocab") return senseMode(s) === "dict" ? "dict" : `${s.senseEngine}:${llmLabel(s)}`;
  return "dict";
}

const useLlmLink = (s) => s.linkEngine === "llm" && hasLlmKey(s);
const senseMode = (s) => (hasLlmKey(s) ? s.senseEngine : "dict");

let dictLoad = null;
/**
 * Loads the local dictionary once (retried after a failure).
 * @returns {Promise<void>}
 */
function ensureDict() {
  dictLoad ??= FTPhon.load(
    chrome.runtime.getURL("data/dict.json"),
    chrome.runtime.getURL("data/cmu-extra.json"),
  ).catch((e) => {
    dictLoad = null;
    throw e;
  });
  return dictLoad;
}
async function analyzeLocal(text, s) {
  await withTimeout(ensureDict(), OFFSCREEN_TIMEOUT_MS, "dict load");
  return FTPhon.analyze(text, { threshold: +s.vocabThreshold || 8000 });
}

const sectionRunners = {
  tr: ({ text, s, signal, lang }) => translateCard(text, lang, s, signal),
  async ipa({ s, local, signal, lang }) {
    if (lang !== "en") return null;
    const d = await local;
    const ipa = { standard: d.ipa.standard, linked: d.ipa.linked };
    if (!d.oov?.length || !hasLlmKey(s)) return ipa;
    try {
      const map = await llmJson(s, FTEnrich.OOV_SYSTEM, d.oov.join(", "), { maxTokens: 120, signal });
      return {
        standard: FTEnrich.fillOovIpa(ipa.standard, map),
        linked: FTEnrich.fillOovIpa(ipa.linked, map),
        oovFilled: d.oov,
      };
    } catch (e) {
      if (signal.aborted) throw e;
      console.warn(LOG, "oov ipa failed", errText(e));
      return ipa;
    }
  },
  async link({ text, s, local, signal, lang }) {
    if (lang !== "en") return { items: [] };
    const rules = (await local).linking;
    if (!useLlmLink(s)) return { items: rules };
    const llm = parseLinking(
      await llmJson(s, LINK_SYSTEM, linkPrompt(text, rules), { maxTokens: 500, signal }),
      text,
    );
    return { items: mergeLinking(rules, llm) };
  },
  async vocab({ text, s, local, signal, lang }) {
    if (lang !== "en") return { words: [] };
    const words = vocabFromLocal((await local).words);
    const mode = senseMode(s);
    if (mode === "dict" || !words.length) return { words };
    if (mode === "llm") {
      const glosses = await llmJson(s, GLOSS_SYSTEM, glossPrompt(text, words), { maxTokens: 200, signal });
      return {
        words: applyPicks(
          words.map((w) => ({ ...w, senses: [] })),
          glosses,
        ),
      };
    }
    const ambiguous = words.filter(needsPick);
    if (!ambiguous.length) return { words };
    const picked = applyPicks(
      ambiguous,
      await llmJson(s, PICK_SYSTEM, pickPrompt(text, ambiguous), { maxTokens: 100, signal }),
    );
    return { words: words.map((w) => picked[ambiguous.indexOf(w)] || w) };
  },
};

async function runSection(name, ctx) {
  const { data, cached } = await runSectionRaw(name, ctx);
  return { data: FTZh.localizeZh(data, ctx.s), cached };
}

async function runSectionRaw(name, ctx) {
  const engine = engineOf(name, ctx.s);
  trace(ctx.traceId, `${name} start`, { engine });
  const ckey = `${name}|${engine}|${ctx.text}`;
  const hit = sectionCache.get(ckey) || (await FTStore.get("enrich", ckey))?.data;
  if (hit) {
    sectionCache.set(ckey, hit);
    trace(ctx.traceId, `${name} cache hit`);
    return { data: hit, cached: true };
  }
  let data;
  try {
    data = await sectionRunners[name](ctx);
  } catch (e) {
    FTTrace.error("bg", ctx.traceId, `${name} failed`, e);
    throw e;
  }
  trace(ctx.traceId, `${name} done`, { engine });
  sectionCache.set(ckey, data);
  if (name !== "ipa") FTStore.put("enrich", ckey, { data, ts: Date.now() });
  return { data, cached: false };
}

/**
 * Starts (or reuses) the card-section job for a text.
 * @param {string} text
 * @param {string} traceId
 * @param {{claim?: boolean}} [options] claim: a card owns the job, so prefetch cancel won't abort it
 * @returns {Promise<object>}
 */
function startEnrich(text, traceId, { claim = false } = {}) {
  let job = inflight.get(text);
  if (job) trace(traceId, "job reused", { from: job.traceId });
  else {
    trace(traceId, "job new");
    job = { ctrl: new AbortController(), claimed: false, traceId, sections: {} };
    job.ready = launchSections(text, job);
    inflight.set(text, job);
  }
  if (claim) job.claimed = true;
  return job.ready;
}

async function launchSections(text, job) {
  const { traceId } = job;
  const s = (job.s = await getSettings());
  const local = (job.local = analyzeLocal(text, s));
  local.catch((e) => FTTrace.error("bg", traceId, "local analyze failed", e));
  const lang = FTLang.guess(text).replace(/^auto$/, "en");
  if (lang !== "en") trace(traceId, "non-English selection", { lang });
  const ctx = { text, s, local, signal: job.ctrl.signal, traceId, lang };
  for (const name of FTEnrich.SECTIONS)
    job.sections[name] = withTimeout(runSection(name, ctx), SECTION_TIMEOUT_MS, `section ${name}`);
  Promise.allSettled(Object.values(job.sections)).then(() => {
    if (inflight.get(text) === job) inflight.delete(text);
  });
  return job;
}

let lastConnWarm = 0;
/** Warms the offscreen document, connections and the local model. */
async function warmUp() {
  ensureOffscreen().catch((e) => console.warn(LOG, "warm offscreen failed", e));
  if (Date.now() - lastConnWarm < 30000) return;
  lastConnWarm = Date.now();
  const s = await getSettings();
  isAppUp().catch(() => {});
  if (hasLlmKey(s))
    fetch("https://api.openai.com/v1/models", { method: "HEAD" }).catch((e) =>
      console.warn(LOG, "connection warm-up failed", errText(e)),
    );
}

/**
 * Starts analysing a selection before the user opens the card.
 * @param {string} text
 */
async function handlePrefetch(text) {
  const s = await getSettings();
  if (!s.prefetchEnrich) return;
  const id = FTTrace.newId("p");
  trace(id, "prefetch", { text: FTTrace.clip(text) });
  prefetchAudio(text, s, id);
  await startEnrich(text, id);
}
/**
 * Aborts an unclaimed prefetch job.
 * @param {string} text
 */
function cancelPrefetch(text) {
  const job = inflight.get(text);
  if (!job || job.claimed) return;
  job.ctrl.abort();
  inflight.delete(text);
  console.log(LOG, "prefetch cancelled");
}

function prefetchAudio(text, s, traceId) {
  if (!s.prefetchAudio || pickTts(s) === "system") return;
  trace(traceId, "prefetchAudio start", { engine: isRealtime(s) ? "realtime" : pickTts(s) });
  const fail = (e) => FTTrace.error("bg", traceId, "prefetchAudio failed", e);
  try {
    if (isRealtime(s)) realtimeMsg("rt-prefetch", text, 1, s).catch(fail);
    else synth(text, 1, s).catch(fail);
  } catch (e) {
    fail(e);
  }
}

/**
 * Streams card sections (translation, IPA, linking, vocabulary) to a card.
 * @param {string} text
 * @param {(m: object) => boolean} post
 * @param {AbortSignal} signal aborted when the card closes
 * @param {string} traceId
 */
async function handleEnrich(text, post, signal, traceId) {
  trace(traceId, "enrich start", { text: FTTrace.clip(text) });
  lastEnrich = { at: Date.now(), step: "start", traceId };
  const job = await startEnrich(text, traceId, { claim: true });
  lastEnrich.step = "sections running";
  abortJobWith(signal, job);
  const t0 = performance.now();
  setTimeout(() => prefetchAudio(text, job.s, traceId));
  job.local.then(
    (d) => d && post({ type: "local", data: d }),
    () => {},
  );
  await Promise.all(
    Object.entries(job.sections).map(([name, promise]) => postSection(name, promise, post, signal, traceId)),
  );
  lastEnrich.step = "sections posted";
  if (!signal.aborted) trace(traceId, "all sections posted", { ms: Math.round(performance.now() - t0) });
}

function abortJobWith(signal, job) {
  if (signal.aborted) job.ctrl.abort();
  else signal.addEventListener("abort", () => job.ctrl.abort(), { once: true });
}

async function postSection(name, promise, post, signal, traceId) {
  try {
    const { data, cached } = await promise;
    if (post({ type: "section", name, data, cached })) trace(traceId, `post ${name}`, { cached });
  } catch (e) {
    if (signal.aborted) return;
    if (
      post({
        type: "section",
        name,
        failed: true,
        offline: isOfflineError(e),
        noEngine: !!e.noEngine,
        message: errText(e),
      })
    )
      trace(traceId, `post ${name} failed-section`, { message: errText(e) });
  }
}

/**
 * In-flight job count and last request, for diagnostics.
 * @returns {object}
 */
const enrichStatus = () => ({
  inflight: inflight.size,
  lastEnrich: lastEnrich && { ...lastEnrich, agoSec: Math.round((Date.now() - lastEnrich.at) / 1000) },
});

/** Aborts and forgets every job. */
function clearEnrichJobs() {
  for (const job of inflight.values()) job.ctrl.abort();
  inflight.clear();
}
