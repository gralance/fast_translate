// 划词卡片：分区块并行（tr 翻译 / ipa 本地词典 / link 连音 / vocab 生词）
//   每个区块是独立的请求，完成一个就整块送给卡片（不逐字显示）
//   引擎由设定决定（trEngine / linkEngine / senseEngine）；失败则该区块退回本地结果
//   预取：小圆点出现时 content 送 ft-prefetch，结果放进 inflight，点击时直接接手
/* exported ensureDict, sectionCache, inflight, startEnrich, warmUp, handlePrefetch, cancelPrefetch, handleEnrich, enrichStatus, clearEnrichJobs */
const { LINK_SYSTEM, PICK_SYSTEM, GLOSS_SYSTEM, linkPrompt, mergeLinking, vocabFromLocal, needsPick, pickPrompt, glossPrompt, applyPicks, parseLinking, cleanTranslation } = FTEnrich;
const sectionCache = new FTUtil.LRU(600);   // section|engine|text -> data
const inflight = new Map();          // text -> job：{ ctrl, claimed, traceId, ready: Promise<job>, s, local, sections: {name: Promise} }
let lastEnrich = null;               // { at, step, traceId }：卡片超时诊断用

// 每个区块用哪个引擎（也是缓存键的一部分）
function engineOf(section, s) {
  if (section === "tr") return s.trEngine === "llm" ? llmLabel(s) : s.trEngine;
  if (section === "link") return s.linkEngine === "llm" ? llmLabel(s) : "rules";
  if (section === "vocab") return s.senseEngine === "dict" ? "dict" : `${s.senseEngine}:${llmLabel(s)}`;
  return "dict";
}

// 本地分析（离线词典 + 连音规则），通常 < 20 ms
// 直接在 service worker 里查词典（不经 offscreen，少一个会卡住的环节）；service worker 每次被唤醒时重新载入（约 0.1 秒）
let dictLoad = null;
function ensureDict() {
  dictLoad ??= FTPhon.load(chrome.runtime.getURL("data/dict.json"), chrome.runtime.getURL("data/cmu-extra.json"))
    .catch((e) => { dictLoad = null; throw e; });
  return dictLoad;
}
async function analyzeLocal(text, s) {
  await withTimeout(ensureDict(), OFFSCREEN_TIMEOUT_MS, "dict load");
  return FTPhon.analyze(text, { threshold: +s.vocabThreshold || 8000 });
}

// 各区块的执行函数：({text, s, local, signal}) → data；local 是 Promise<本地分析>
const sectionRunners = {
  async tr({ text, s, signal, lang }) {
    if (LOCAL_MODELS[s.trEngine]) {
      try { return { text: await localServerTranslate(text, LOCAL_MODELS[s.trEngine], signal, lang) }; }
      catch (e) {
        // 扩展要能独立运作：本地 App 没开或出错时，有 key 就直接改用大模型
        if (signal.aborted || !hasLlmKey(s)) throw e;
        console.warn(LOG, "local translate unavailable, using LLM:", errText(e));
      }
    }
    // max_tokens 依长度设上限（中文约 2–3 token/英文词），避免偶发的冗长输出拉高 P90
    const maxTokens = FTEnrich.maxTokensFor(text);
    return { text: cleanTranslation(await llmText(s, FTEnrich.trSystem(lang, FTLang.langName(lang)), text, { signal, maxTokens })) };
  },
  // 标准音标：本地词典（CMUdict）；只有查不到的词才请大模型补这几个词
  async ipa({ s, local, signal, lang }) {
    if (lang !== "en") return null; // 音标 / 连音 / 生词只适用英文
    const d = await local;
    const ipa = { standard: d.ipa.standard, linked: d.ipa.linked };
    if (!d.oov?.length || !hasLlmKey(s)) return ipa;
    try {
      const map = await llmJson(s, FTEnrich.OOV_SYSTEM, d.oov.join(", "), { maxTokens: 120, signal });
      return { standard: FTEnrich.fillOovIpa(ipa.standard, map), linked: FTEnrich.fillOovIpa(ipa.linked, map), oovFilled: d.oov };
    } catch (e) { if (signal.aborted) throw e; console.warn(LOG, "oov ipa failed", errText(e)); return ipa; }
  },
  // 规则优先：本地规则先找出连音，大模型只补充/修正规则漏掉或错的
  async link({ text, s, local, signal, lang }) {
    if (lang !== "en") return { items: [] };
    const rules = (await local).linking;
    if (s.linkEngine !== "llm") return { items: rules };
    const llm = parseLinking(await llmJson(s, LINK_SYSTEM, linkPrompt(text, rules), { maxTokens: 500, signal }), text);
    return { items: mergeLinking(rules, llm) };
  },
  async vocab({ text, s, local, signal, lang }) {
    if (lang !== "en") return { words: [] };
    const words = vocabFromLocal((await local).words);
    if (s.senseEngine === "dict" || !words.length) return { words };
    if (s.senseEngine === "llm") {
      const glosses = await llmJson(s, GLOSS_SYSTEM, glossPrompt(text, words), { maxTokens: 200, signal });
      return { words: applyPicks(words.map((w) => ({ ...w, senses: [] })), glosses) };
    }
    const ambiguous = words.filter(needsPick);
    if (!ambiguous.length) return { words };
    const picked = applyPicks(ambiguous, await llmJson(s, PICK_SYSTEM, pickPrompt(text, ambiguous), { maxTokens: 100, signal }));
    return { words: words.map((w) => picked[ambiguous.indexOf(w)] || w) };
  },
};

// 一个区块：缓存 → 执行；记录耗时。缓存存原文，回传前才转台湾用语（改设定立即生效）
async function runSection(name, ctx) {
  const { data, cached } = await runSectionRaw(name, ctx);
  return { data: FTZh.localizeZh(data, ctx.s), cached };
}

async function runSectionRaw(name, ctx) {
  const engine = engineOf(name, ctx.s);
  trace(ctx.traceId, `${name} start`, { engine });
  const ckey = `${name}|${engine}|${ctx.text}`;
  const hit = sectionCache.get(ckey) || (await FTStore.get("enrich", ckey))?.data;
  if (hit) { sectionCache.set(ckey, hit); trace(ctx.traceId, `${name} cache hit`); return { data: hit, cached: true }; }
  let data;
  try { data = await sectionRunners[name](ctx); }
  catch (e) { FTTrace.error("bg", ctx.traceId, `${name} failed`, e); throw e; }
  trace(ctx.traceId, `${name} done`, { engine });
  sectionCache.set(ckey, data);
  if (name !== "ipa") FTStore.put("enrich", ckey, { data, ts: Date.now() });
  return { data, cached: false };
}

// 开始（或接手已在进行的）某段文字的所有区块请求；claim=true 表示卡片接手（之后不会被预取取消）
// job 同步登记进 inflight（在等设定之前），同一段文字同时预取 + 点击也只会有一个 job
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
  const lang = FTLang.guess(text).replace(/^auto$/, "en"); // 没有字母的选取（数字等）照旧走英文流程
  if (lang !== "en") trace(traceId, "non-English selection", { lang });
  const ctx = { text, s, local, signal: job.ctrl.signal, traceId, lang };
  // 每个区块最多 SECTION_TIMEOUT_MS：超时就回报失败（卡片改用本地结果），不会无限转圈
  for (const name of FTEnrich.SECTIONS) job.sections[name] = withTimeout(runSection(name, ctx), SECTION_TIMEOUT_MS, `section ${name}`);
  Promise.allSettled(Object.values(job.sections)).then(() => { if (inflight.get(text) === job) inflight.delete(text); });
  return job;
}

// 选取文字时（点击前）预热：offscreen 词典载入内存 + 与大模型供应商先建好 HTTPS 连线（TLS 握手约 100–300 ms）
// 预热连线只送不带 key 的 HEAD 请求（回 401，不计费）；30 秒内不重复
let lastConnWarm = 0;
const PROVIDER_ORIGINS = { openai: "https://api.openai.com/v1/models", claude: "https://api.anthropic.com/v1/models" };
async function warmUp() {
  ensureOffscreen().catch((e) => console.warn(LOG, "warm offscreen failed", e));
  if (Date.now() - lastConnWarm < 30000) return;
  lastConnWarm = Date.now();
  const s = await getSettings();
  const usesLlm = s.trEngine === "llm" || s.linkEngine === "llm" || s.senseEngine !== "dict";
  if (usesLlm) fetch(PROVIDER_ORIGINS[s.provider], { method: "HEAD" }).catch((e) => console.warn(LOG, "connection warm-up failed", errText(e)));
}

async function handlePrefetch(text) {
  const s = await getSettings();
  if (!s.prefetchEnrich) return;
  const id = FTTrace.newId("p");
  trace(id, "prefetch", { text: FTTrace.clip(text) });
  prefetchAudio(text, s, id);
  await startEnrich(text, id);
}
// 选取改变：没被卡片接手的预取就中止
function cancelPrefetch(text) {
  const job = inflight.get(text);
  if (!job || job.claimed) return;
  job.ctrl.abort();
  inflight.delete(text);
  console.log(LOG, "prefetch cancelled");
}

// 朗读预取只是加速：任何错误（包括同步 throw）都不能影响卡片
function prefetchAudio(text, s, traceId) {
  if (!s.prefetchAudio || pickTts(s) === "system") return;
  trace(traceId, "prefetchAudio start", { engine: isRealtime(s) ? "realtime" : pickTts(s) });
  const fail = (e) => FTTrace.error("bg", traceId, "prefetchAudio failed", e);
  try {
    if (isRealtime(s)) realtimeMsg("rt-prefetch", text, 1, s).catch(fail);
    else synth(text, 1, s).catch(fail);
  } catch (e) { fail(e); }
}

// 卡片打开：接手（或开始）job，每个区块完成就送 {type:"section"}；失败则送 failed（卡片改用本地后备）
async function handleEnrich(text, post, signal, traceId) {
  trace(traceId, "enrich start", { text: FTTrace.clip(text) });
  lastEnrich = { at: Date.now(), step: "start", traceId };
  const job = await startEnrich(text, traceId, { claim: true });
  lastEnrich.step = "sections running";
  abortJobWith(signal, job);
  const t0 = performance.now();
  setTimeout(() => prefetchAudio(text, job.s, traceId)); // 可选的加速，放在区块之后、且绝不让它中断区块回报
  // 本地分析只当后备资料：不阻塞各区块（之前在这里 await，offscreen 卡住时整张卡片一直转圈）
  job.local.then((d) => d && post({ type: "local", data: d }), () => {});
  await Promise.all(Object.entries(job.sections).map(([name, promise]) => postSection(name, promise, post, signal, traceId)));
  lastEnrich.step = "sections posted";
  if (!signal.aborted) trace(traceId, "all sections posted", { ms: Math.round(performance.now() - t0) });
}

// 卡片关闭（port 断线）→ 中止 job 未完成的请求；断线可能发生在等 job 的期间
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
    if (post({ type: "section", name, failed: true, offline: isOfflineError(e), message: errText(e) })) trace(traceId, `post ${name} failed-section`, { message: errText(e) });
  }
}

// 诊断：进行中的 job 数与最后一次卡片请求
const enrichStatus = () => ({ inflight: inflight.size, lastEnrich: lastEnrich && { ...lastEnrich, agoSec: Math.round((Date.now() - lastEnrich.at) / 1000) } });

// 自我修复：中止并清掉所有进行中的 job
function clearEnrichJobs() {
  for (const job of inflight.values()) job.ctrl.abort();
  inflight.clear();
}
