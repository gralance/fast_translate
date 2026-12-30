// FastTranslate background service worker
// 负责：快捷键 / 右键选单、调用大模型（streaming）、TTS、缓存、经 offscreen 播放与录音、跟读评分、每日备份
// 日志前缀 [ft:bg]：在 chrome://extensions → Service Worker 主控台搜寻即可定位
importScripts("lib/util.js", "lib/trace.js", "lib/settings.js", "lib/store.js", "lib/backup.js", "lib/enrich.js", "lib/phon.js", "lib/lang.js");

const { LRU, bytesToBase64, extractJsonObject } = FTUtil;
const LOG = "[ft:bg]";
const errText = (e) => String(e?.message || e);
const trace = (id, step, extra) => FTTrace.step("bg", id, step, extra);
FTTrace.captureGlobalErrors("bg");

// =====================================================================
// 设定
// =====================================================================
async function getSettings() {
  const s = { ...FT_DEFAULTS, ...(await chrome.storage.local.get(FT_DEFAULTS)) };
  // 防呆：空值或无效值一律回到默认
  for (const k in FT_DEFAULTS) if (typeof FT_DEFAULTS[k] === "string" && !s[k] && FT_DEFAULTS[k]) s[k] = FT_DEFAULTS[k];
  if (!["openai", "claude"].includes(s.provider)) s.provider = s.openaiKey ? "openai" : "claude";
  return s;
}

// =====================================================================
// 每日自动备份（rolling 3 天）
// =====================================================================
// service worker 每次被唤醒都会执行这里：已有 alarm 就不要重建（重建会把排程往后推）
chrome.alarms.get("ft-backup").then((a) => a || chrome.alarms.create("ft-backup", { periodInMinutes: 60, delayInMinutes: 1 }));
const backupIfDue = () => FTBackup.runIfDue().catch((e) => console.warn(LOG, "backup failed", e));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ft-backup") backupIfDue(); });
chrome.runtime.onStartup.addListener(backupIfDue);

// =====================================================================
// 一次性讯息（设定页、content script、bitrans）
// =====================================================================
// 把 promise 的结果回给 sendMessage 的呼叫端；回传 true 让 Chrome 保留通道
function replyWith(promise, reply, toOk) {
  promise.then((v) => reply({ ok: true, ...toOk(v) }), (e) => reply({ ok: false, error: errText(e) }));
  return true;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  switch (msg?.type) {
    case "backup-now": return replyWith(FTBackup.run(), reply, (stamp) => ({ stamp }));
    case "backup-restore": return replyWith(FTBackup.restore(msg.data), reply, () => ({}));
    case "bi-translate": return replyWith(biTranslate(msg.texts, msg.context, msg.langs, msg.local), reply, (out) => ({ out }));
    case "ft-prefetch": handlePrefetch(msg.text).catch((e) => console.warn(LOG, "prefetch failed", errText(e))); return;
    case "ft-prefetch-cancel": cancelPrefetch(msg.text); return;
    case "ft-warm": warmUp(); return;
    case "ft-diag": reply(diagnostics()); return;
    case "ft-trace": FTTrace.record(msg.ev); return;
    case "ft-audio-ended": notifyAudioEnded(); return;
    case "ft-debug-report": return replyWith(debugReport(msg.card), reply, (report) => ({ report }));
    case "ft-self-heal": return replyWith(selfHeal("manual"), reply, (r) => r);
  }
});

// 卡片超时时回报背景程式状态，方便不开 DevTools 就能判断卡在哪里
const SW_STARTED = Date.now();
let lastEnrich = null; // { at, step }
const portStats = { posted: 0, failed: 0, lastError: "", handlerError: "" }; // 卡片连线：送出/失败次数与最后错误
function diagnostics() {
  return { version: chrome.runtime.getManifest().version, upSec: Math.round((Date.now() - SW_STARTED) / 1000),
    dict: FTPhon.ready, inflight: inflight.size, lastEnrich: lastEnrich && { ...lastEnrich, agoSec: Math.round((Date.now() - lastEnrich.at) / 1000) }, port: { ...portStats } };
}

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

// =====================================================================
// 双语对照：右键选单 / 快捷键
// =====================================================================
const isPdfUrl = (u) => /\.pdf($|[?#])/i.test(u || "");
const openPdfViewer = (u) => chrome.tabs.create({ url: chrome.runtime.getURL("pdf.html") + "?file=" + encodeURIComponent(u) });

// =====================================================================
// 安装 / 更新：自我修复（不需要移除再载入扩展），并把新的 content script 注入已开启的分页（不用重新整理）
// =====================================================================
chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  const now = chrome.runtime.getManifest().version;
  if (reason === "update") console.log(LOG, `updated from ${previousVersion} to ${now}`);
  if (reason === "install" || reason === "update") selfHeal(reason).catch((e) => FTTrace.error("bg", null, "self-heal failed", e));
});

// 修复：关掉旧的 offscreen、清掉易变的缓存、修正设定值（保留金钥）、重建 alarm、重新注入 content script
async function selfHeal(reason) {
  const done = [];
  if (await chrome.offscreen.hasDocument?.().catch(() => false)) {
    await chrome.offscreen.closeDocument().catch(() => {});
    creatingOffscreen = null;
    done.push("offscreen closed");
  }
  sectionCache.map.clear(); audioCache.map.clear(); inflight.clear();
  if (reason !== "install") { await FTStore.clear("enrich"); done.push("enrich cache cleared"); }
  done.push(`settings fixed: ${(await migrateSettings()).join(", ") || "none"}`);
  await chrome.alarms.clear("ft-backup");
  await chrome.alarms.create("ft-backup", { periodInMinutes: 60, delayInMinutes: 1 });
  done.push(`content scripts injected into ${await reinjectContentScripts()} tabs`);
  console.log(LOG, "self-heal", reason, done.join("; "));
  return { done };
}

// 已知设定的值型别不对就改回默认值（金钥除外，金钥只接受字串）
async function migrateSettings() {
  const stored = await chrome.storage.local.get(Object.keys(FT_DEFAULTS));
  const fix = {};
  for (const [k, v] of Object.entries(stored)) if (typeof v !== typeof FT_DEFAULTS[k]) fix[k] = /Key$/.test(k) && v == null ? "" : FT_DEFAULTS[k];
  if (Object.keys(fix).length) await chrome.storage.local.set(fix);
  return Object.keys(fix);
}

async function reinjectContentScripts() {
  const cs = chrome.runtime.getManifest().content_scripts.find((c) => c.js.includes("content.js"));
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  const results = await Promise.allSettled(tabs.map((t) =>
    chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: cs.js })));
  return results.filter((r) => r.status === "fulfilled").length;
}

// 除错报告：版本、设定（金钥遮罩）、最近的 trace 与错误、背景状态
async function debugReport(card) {
  const s = await getSettings();
  const masked = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, /Key$/.test(k) ? (v ? `set (${String(v).length} chars)` : "") : v]));
  const { traces, errors } = await FTTrace.snapshot();
  return { version: chrome.runtime.getManifest().version, at: new Date().toISOString(), userAgent: navigator.userAgent,
    settings: masked, diagnostics: diagnostics(), card: card || null,
    trace: card?.traceId ? traces.find((t) => t.id === card.traceId) || null : traces[0] || null, traces: traces.slice(0, 10), errors };
}

const PAGE_MENU_ON = "中英對照此網頁", PAGE_MENU_OFF = "關閉中英對照";
const bilingualTabs = new Set(); // 已开启整页中英对照的分页（右键选单显示「关闭」）
const setPageMenuTitle = (tabId) => chrome.contextMenus.update("ft-page", { title: bilingualTabs.has(tabId) ? PAGE_MENU_OFF : PAGE_MENU_ON }, () => void chrome.runtime.lastError);
chrome.tabs.onActivated.addListener(({ tabId }) => setPageMenuTitle(tabId));
chrome.tabs.onRemoved.addListener((tabId) => bilingualTabs.delete(tabId));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => { if (info.status === "loading" && bilingualTabs.delete(tabId) && tab.active) setPageMenuTitle(tabId); });

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "ft-page", title: PAGE_MENU_ON, contexts: ["page", "selection", "frame"] });
    chrome.contextMenus.create({ id: "ft-pdf", title: "FastTranslate：PDF 双语对照", contexts: ["page", "frame"], documentUrlPatterns: ["*://*/*.pdf", "*://*/*.pdf?*", "file:///*.pdf", "file:///*.PDF", "*://*/*.PDF"] });
    chrome.contextMenus.create({ id: "ft-pdf-link", title: "FastTranslate：用双语对照打开这个 PDF", contexts: ["link"], targetUrlPatterns: ["*://*/*.pdf", "*://*/*.pdf?*", "*://*/*.PDF"] });
  });
}
chrome.runtime.onInstalled.addListener(createMenus);
chrome.runtime.onStartup.addListener(createMenus);

async function toggleBilingualPage(tab) {
  if (!tab?.id) return;
  if (isPdfUrl(tab.url)) return openPdfViewer(tab.url);
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["lib/lang.js", "lib/bitrans.js", "lib/biqueue.js", "page.js"] });
    if (res?.[0]?.result) bilingualTabs.add(tab.id); else bilingualTabs.delete(tab.id);
    setPageMenuTitle(tab.id);
  } catch (e) {
    // 可能是 Chrome 内建 PDF 检视器（网址不以 .pdf 结尾）
    const ct = await fetch(tab.url, { method: "HEAD" }).then((r) => r.headers.get("content-type") || "").catch(() => "");
    if (/pdf/i.test(ct)) return openPdfViewer(tab.url);
    console.warn(LOG, "cannot inject bilingual page script", tab.url, e);
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "ft-page") toggleBilingualPage(tab);
  else if (info.menuItemId === "ft-pdf") openPdfViewer(info.frameUrl || info.pageUrl || tab.url);
  else if (info.menuItemId === "ft-pdf-link") openPdfViewer(info.linkUrl);
});

chrome.commands.onCommand.addListener((cmd, tab) => {
  if (cmd === "bilingual-page") return toggleBilingualPage(tab);
  if (cmd !== "translate-selection" || !tab?.id) return;
  chrome.tabs.sendMessage(tab.id, { type: "ft-trigger" }).catch(() => {}); // 该页没有 content script（如 chrome://）
});

// =====================================================================
// 大模型 HTTP 呼叫（共用）
// =====================================================================
const ANTHROPIC_VERSION = "2026-10-21";
const noEffortModels = new Set(); // 不接受 reasoning_effort 的 OpenAI 模型（400 后记住）
const supportsEffort = (model) => !noEffortModels.has(model) && /^(gpt-[56]|o\d)/.test(model);

async function httpError(label, res, max = 300) {
  return new Error(`${label} ${res.status}: ${(await res.text()).slice(0, max)}`);
}

function claudeFetch(s, body, signal) {
  return fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      "x-api-key": s.anthropicKey,
      "anthropic-version": ANTHROPIC_VERSION,
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(body),
  });
}

function openaiPost(path, s, body, signal) {
  return fetch(`https://api.openai.com/v1/${path}`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` },
    body: JSON.stringify(body),
  });
}

// chat/completions；速度优先：推理模型送 reasoning_effort=none，模型不支持（400）就记住并重送
async function openaiChat(s, body, signal) {
  if (supportsEffort(body.model)) body = { ...body, reasoning_effort: "none" };
  let res = await openaiPost("chat/completions", s, body, signal);
  if (res.status === 400 && body.reasoning_effort) {
    noEffortModels.add(body.model);
    const { reasoning_effort, ...rest } = body;
    res = await openaiPost("chat/completions", s, rest, signal);
  }
  if (!res.ok) throw await httpError("OpenAI API", res);
  return res;
}

// =====================================================================
// 双语对照：大模型批次翻译（输入字串阵列，输出同长度阵列）
// =====================================================================
let biCache;
function biSystemPrompt(context, langs = []) {
  const other = [...new Set(langs.filter((l) => l && l !== "en"))];
  const src = other.length ? `来源语言：${[...new Set(langs)].map((l) => FTLang.langName(l) || l).join("、").replace("auto", "自动侦测")}（可能混合多种语言，请自动侦测每一条）。` : "";
  return `把使用者给的 JSON 字串阵列逐条翻译成自然流畅的繁体中文（台湾用语）。${src}${context ? "背景：" + context + "。" : ""}
专有名词、人名、程式码保留原文。只输出 JSON：{"t":[与输入同样数量与顺序的译文]}，不要其他文字。`;
}

async function biTranslateViaLLM(s, items, context, langs) {
  const sys = biSystemPrompt(context, langs);
  const user = JSON.stringify(items);
  if (s.provider === "claude" && s.anthropicKey) {
    const res = await claudeFetch(s, { model: s.claudeModel, max_tokens: 8192, thinking: { type: "disabled" }, system: sys, messages: [{ role: "user", content: user }] });
    if (!res.ok) throw await httpError("Claude API", res, 200);
    return (await res.json()).content?.map((c) => c.text || "").join("");
  }
  if (!s.openaiKey) throw new Error("没有可用的 API Key");
  const res = await openaiChat(s, { model: s.openaiModel, response_format: { type: "json_object" },
    messages: [{ role: "system", content: sys }, { role: "user", content: user }] });
  return (await res.json()).choices?.[0]?.message?.content;
}

// local=true：内建翻译不可用时的后备——划词翻译设成本地模型就用本地模型（逐段），失败且有 key 再用大模型
async function biTranslate(texts, context = "", langs = [], local = false) {
  biCache ??= new LRU(3000);
  const out = texts.map((t) => biCache.get(t));
  const todo = texts.map((_, i) => i).filter((i) => out[i] == null);
  if (!todo.length) return out;
  const items = todo.map((i) => texts[i]);
  const itemLangs = todo.map((i) => langs?.[i] || "");
  const s = await getSettings();
  let arr = null;
  const model = local && LOCAL_MODELS[s.trEngine];
  if (model) {
    try { arr = await Promise.all(items.map((t, k) => localServerTranslate(t, model, null, itemLangs[k]))); }
    catch (e) { if (!(s.provider === "claude" ? s.anthropicKey : s.openaiKey)) throw e; console.warn(LOG, "bi local translate failed, using LLM:", errText(e)); }
  }
  if (!arr) {
    const content = await withLlmSlot(null, () => biTranslateViaLLM(s, items, context, itemLangs)); // 与划词共用同时请求上限
    arr = extractJsonObject(content)?.t;
  }
  if (!Array.isArray(arr) || arr.length !== items.length) throw new Error("大模型译文数量不符");
  todo.forEach((i, k) => { out[i] = String(arr[k] || ""); if (out[i]) biCache.set(texts[i], out[i]); });
  return out;
}

// =====================================================================
// 划词卡片：分区块并行（tr 翻译 / ipa 本地词典 / link 连音 / vocab 生词）
//   每个区块是独立的请求，完成一个就整块送给卡片（不逐字显示）
//   引擎由设定决定（trEngine / linkEngine / senseEngine）；失败则该区块退回本地结果
//   预取：小圆点出现时 content 送 ft-prefetch，结果放进 inflight，点击时直接接手
// =====================================================================
const { LINK_SYSTEM, PICK_SYSTEM, GLOSS_SYSTEM, linkPrompt, mergeLinking, vocabFromLocal, needsPick, pickPrompt, glossPrompt, applyPicks, parseLinking, cleanTranslation } = FTEnrich;
const sectionCache = new LRU(600);   // section|engine|text -> data
const audioCache = new LRU(100);     // engine|voice|rate|text -> Promise<base64>
const inflight = new Map();          // text -> { ctrl, s, local, claimed, sections: {name: Promise} }
const LOCAL_SERVER = "http://127.0.0.1:5317";
const LOCAL_MODELS = { "local-1.8b": "HY-MT1.5-1.8B-Q8_0.gguf", "local-7b": "Hunyuan-MT-7B.Q4_K_M.gguf" };
const LOCAL_SERVER_DOWN = "請先啟動課堂逐字稿 App（npm start）";
const isOfflineError = (e) => !navigator.onLine || /Failed to fetch|NetworkError/i.test(errText(e));

// 同时进行的模型请求上限（预取 + 点击共用；超过就排队，被中止的排队请求直接放弃）
const MAX_CONCURRENT_LLM = 10;
let llmActive = 0;
const llmQueue = [];
async function withLlmSlot(signal, fn) {
  if (llmActive >= MAX_CONCURRENT_LLM) {
    await new Promise((resolve, reject) => {
      llmQueue.push(resolve);
      signal?.addEventListener("abort", () => { const i = llmQueue.indexOf(resolve); if (i >= 0) llmQueue.splice(i, 1); reject(new DOMException("aborted", "AbortError")); });
    });
  }
  llmActive++;
  try { return await fn(); }
  finally { llmActive--; llmQueue.shift()?.(); }
}

// 一次非串流的大模型呼叫（区块要整块显示，串流没有好处）；回传文字
const llmText = (s, system, user, opts = {}) => withLlmSlot(opts.signal, () => llmTextNow(s, system, user, opts));
async function llmTextNow(s, system, user, { json = false, maxTokens = 1024, signal } = {}) {
  if (s.provider === "claude") {
    if (!s.anthropicKey) throw new Error("尚未设定 Anthropic API Key（点扩展图标打开设定）");
    const res = await claudeFetch(s, { model: s.claudeModel, max_tokens: maxTokens, thinking: { type: "disabled" }, output_config: { effort: "low" },
      system, messages: [{ role: "user", content: user }] }, signal);
    if (!res.ok) throw await httpError("Claude API", res);
    return (await res.json()).content?.map((c) => c.text || "").join("") || "";
  }
  if (!s.openaiKey) throw new Error("尚未设定 OpenAI API Key（点扩展图标打开设定）");
  const res = await openaiChat(s, { model: s.openaiModel, max_completion_tokens: maxTokens, ...(json ? { response_format: { type: "json_object" } } : {}),
    messages: [{ role: "system", content: system }, { role: "user", content: user }] }, signal);
  return (await res.json()).choices?.[0]?.message?.content || "";
}
const llmJson = async (s, system, user, opts) => extractJsonObject(await llmText(s, system, user, { ...opts, json: true }));

const localServerTranslate = (text, model, signal, lang) => withLlmSlot(signal, () => localServerTranslateNow(text, model, signal, lang));
async function localServerTranslateNow(text, model, signal, lang) {
  let res;
  try {
    res = await fetch(`${LOCAL_SERVER}/api/ext/translate`, { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ text, model, ...(lang && lang !== "en" ? { lang } : {}) }) });
  } catch (e) { if (signal?.aborted) throw e; throw new Error(LOCAL_SERVER_DOWN); }
  if (res.status === 404) throw new Error(LOCAL_SERVER_DOWN + "（版本太旧：请更新并重新启动）");
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error("本地模型：" + (j.error || res.status));
  return j.text;
}

const llmLabel = (s) => (s.provider === "claude" ? s.claudeModel : s.openaiModel);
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
ensureDict().catch((e) => console.warn(LOG, "dict load failed", errText(e)));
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
        if (signal.aborted || !(s.provider === "claude" ? s.anthropicKey : s.openaiKey)) throw e;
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
    const hasKey = s.provider === "claude" ? s.anthropicKey : s.openaiKey;
    if (!d.oov?.length || !hasKey) return ipa;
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

// 一个区块：缓存 → 执行；记录耗时
async function runSection(name, ctx) {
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

// 开始（或接手已在进行的）某段文字的所有区块请求
async function startEnrich(text, traceId) {
  const existing = inflight.get(text);
  if (existing) { trace(traceId, "job reused", { from: existing.traceId }); return existing; }
  trace(traceId, "job new");
  const s = await getSettings();
  const ctrl = new AbortController();
  const local = analyzeLocal(text, s);
  local.catch((e) => console.warn(LOG, "local analyze failed", e));
  const job = { ctrl, s, local, claimed: false, sections: {}, traceId };
  const lang = FTLang.guess(text).replace(/^auto$/, "en"); // 没有字母的选取（数字等）照旧走英文流程
  if (lang !== "en") trace(traceId, "non-English selection", { lang });
  const ctx = { text, s, local, signal: ctrl.signal, traceId, lang };
  // 每个区块最多 SECTION_TIMEOUT_MS：超时就回报失败（卡片改用本地结果），不会无限转圈
  for (const name of FTEnrich.SECTIONS) job.sections[name] = withTimeout(runSection(name, ctx), SECTION_TIMEOUT_MS, `section ${name}`);
  inflight.set(text, job);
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
  if (usesLlm) fetch(PROVIDER_ORIGINS[s.provider], { method: "HEAD" }).catch(() => {});
}
ensureOffscreen().catch(() => {}); // service worker 一启动就载入词典

// 本地翻译模型保持就绪：service worker 启动、设定改变时请 App 预先载入
async function warmLocalModel() {
  const s = await getSettings();
  const model = LOCAL_MODELS[s.trEngine];
  if (!model) return;
  fetch(`${LOCAL_SERVER}/api/ext/translate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, warm: true }) })
    .then((r) => console.log(LOG, "local model warm", model, r.status))
    .catch(() => console.warn(LOG, "local model warm failed:", LOCAL_SERVER_DOWN));
}
warmLocalModel();
chrome.storage.onChanged.addListener((c) => { if (c.trEngine) warmLocalModel(); });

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

// 卡片打开：每个区块完成就送 {type:"section"}；失败则送 failed（卡片改用本地后备）
async function handleEnrich(text, post, signal, traceId) {
  trace(traceId, "enrich start", { text: FTTrace.clip(text) });
  lastEnrich = { at: Date.now(), step: "start", traceId };
  const job = await startEnrich(text, traceId);
  job.claimed = true;
  lastEnrich.step = "sections running";
  signal.addEventListener("abort", () => job.ctrl.abort()); // 卡片关闭：中止未完成的请求
  const t0 = performance.now();
  setTimeout(() => prefetchAudio(text, job.s, traceId)); // 可选的加速，放在区块之后、且绝不让它中断区块回报
  // 本地分析只当后备资料：不阻塞各区块（之前在这里 await，offscreen 卡住时整张卡片一直转圈）
  job.local.then((d) => d && post({ type: "local", data: d }), () => {});
  await Promise.all(Object.entries(job.sections).map(async ([name, promise]) => {
    try {
      const { data, cached } = await promise;
      if (post({ type: "section", name, data, cached })) trace(traceId, `post ${name}`, { cached });
    } catch (e) {
      if (signal.aborted) return;
      if (post({ type: "section", name, failed: true, offline: isOfflineError(e), message: errText(e) })) trace(traceId, `post ${name} failed-section`, { message: errText(e) });
    }
  }));
  lastEnrich.step = "sections posted";
  if (!signal.aborted) trace(traceId, "all sections posted", { ms: Math.round(performance.now() - t0) });
}

// =====================================================================
// TTS
// =====================================================================
function pickTts(s) {
  if (s.ttsEngine === "auto") return s.openaiKey ? "openai" : s.googleKey ? "google" : "system";
  return s.ttsEngine;
}

const TTS_INSTR = "Speak in a natural General American accent at a relaxed conversational pace, with natural connected speech (linking, flapping, reductions) like a native speaker.";
const FALLBACK_AUDIO_MODEL = "gpt-audio-1.5";

async function synthOpenAIAudio(text, rate, model, s) {
  const pace = rate < 1 ? "Speak a bit slower than normal, but keep natural connected speech." : "";
  const res = await openaiPost("chat/completions", s, {
    model,
    modalities: ["text", "audio"],
    audio: { voice: s.openaiVoice, format: "mp3" },
    messages: [
      { role: "system", content: `You are a text-to-speech reader. Read the user's text aloud EXACTLY as written, word for word. Do not add, omit, answer or comment. ${TTS_INSTR} ${pace}` },
      { role: "user", content: text },
    ],
  });
  if (!res.ok) throw await httpError("OpenAI audio", res, 200);
  const data = (await res.json()).choices?.[0]?.message?.audio?.data;
  if (!data) throw new Error("OpenAI audio：没有返回音频");
  return data;
}

async function synthOpenAI(text, rate, s) {
  if (s.openaiTtsModel.startsWith("gpt-audio")) return synthOpenAIAudio(text, rate, s.openaiTtsModel, s);
  const res = await openaiPost("audio/speech", s, {
    model: s.openaiTtsModel,
    voice: s.openaiVoice,
    input: text,
    response_format: "mp3",
    speed: rate,
    instructions: TTS_INSTR,
  });
  // 旧 TTS 模型停用（2027-01-06）后自动改用 gpt-audio
  if (res.status === 404 || res.status === 400) return synthOpenAIAudio(text, rate, FALLBACK_AUDIO_MODEL, s);
  if (!res.ok) throw await httpError("OpenAI TTS", res, 200);
  return bytesToBase64(new Uint8Array(await res.arrayBuffer()));
}

async function synthGoogle(text, rate, s) {
  const res = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(s.googleKey)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: "en-US", name: s.voice },
      audioConfig: { audioEncoding: "MP3", speakingRate: rate },
    }),
  });
  if (!res.ok) throw await httpError("Google TTS", res, 200);
  return (await res.json()).audioContent;
}

// 云端 TTS → base64 MP3；内存缓存 promise（并发同句只打一次 API），并持久存到 IndexedDB
function synth(text, rate, s) {
  const engine = pickTts(s);
  if (engine === "system") return Promise.reject(new Error("system"));
  const voice = engine === "openai" ? s.openaiTtsModel + s.openaiVoice : s.voice;
  const key = `${engine}|${voice}|${rate}|${text}`;
  let p = audioCache.get(key);
  if (!p) {
    p = (async () => {
      const disk = await FTStore.get("audio", key);
      if (disk?.b64) return disk.b64;
      const b64 = await (engine === "openai" ? synthOpenAI(text, rate, s) : synthGoogle(text, rate, s));
      FTStore.put("audio", key, { b64, ts: Date.now() });
      return b64;
    })();
    p.catch(() => audioCache.delete(key)); // 失败不缓存
    audioCache.set(key, p);
  }
  return p;
}

// =====================================================================
// Offscreen 文件（播放、录音、本地词典）
// =====================================================================
let creatingOffscreen;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument?.()) return;
  creatingOffscreen ??= chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["AUDIO_PLAYBACK", "USER_MEDIA"],
    justification: "播放英文朗读音频、跟读录音、常驻本地词典",
  });
  try { await creatingOffscreen; }
  catch (e) { if (!/single offscreen|already/i.test(errText(e))) throw e; } // 并发建立时另一个已建好
  finally { creatingOffscreen = null; }
}

const OFFSCREEN_TIMEOUT_MS = 4000;
const SECTION_TIMEOUT_MS = 12000;
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([promise, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${what} 超时（${ms} ms）`)), ms); })]).finally(() => clearTimeout(timer));
}

// 送讯息给 offscreen；它可能被 Chrome 闲置回收（收不到回应），此时重建后再送一次
async function toOffscreen(msg) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await ensureOffscreen();
    try {
      // offscreen 没回应时不能无限等待（否则卡片所有区块一直转圈）
      const r = await withTimeout(chrome.runtime.sendMessage({ target: "offscreen", ...msg }), OFFSCREEN_TIMEOUT_MS, `offscreen ${msg.type}`);
      if (r !== undefined) return r;
    } catch (e) { console.warn(LOG, "offscreen", msg.type, "attempt", attempt + 1, "failed:", errText(e)); if (attempt) throw e; }
    await new Promise((r) => setTimeout(r, 150));
  }
  return undefined;
}

async function pauseAudio(paused) {
  if (paused) chrome.tts.pause(); else chrome.tts.resume();
  if (await chrome.offscreen.hasDocument?.()) await toOffscreen({ type: paused ? "pause" : "resume" }).catch(() => {});
}
// 播放结束 → 通知所有打开的卡片
const cardPorts = new Set();
const notifyAudioEnded = () => cardPorts.forEach((post) => post({ type: "audio-ended" }));

async function stopAudio() {
  chrome.tts.stop();
  if (await chrome.offscreen.hasDocument?.()) chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
}

// =====================================================================
// OpenAI Realtime（offscreen 以 WebSocket 串流 PCM；这里只发临时金钥）
// =====================================================================
const isRealtime = (s) => pickTts(s) === "openai" && s.openaiTtsModel.startsWith("gpt-realtime");
let ephemeralKey = null; // { value, exp, apiKey }
async function getEphemeralKey(s) {
  const now = Date.now() / 1000;
  if (ephemeralKey && ephemeralKey.apiKey === s.openaiKey && ephemeralKey.exp - now > 60) return ephemeralKey.value;
  const res = await openaiPost("realtime/client_secrets", s, {
    expires_after: { anchor: "created_at", seconds: 600 },
    session: { type: "realtime", model: s.openaiTtsModel },
  });
  if (!res.ok) throw await httpError("Realtime client_secrets", res, 200);
  const j = await res.json();
  ephemeralKey = { value: j.value, exp: j.expires_at || now + 600, apiKey: s.openaiKey };
  return j.value;
}

async function realtimeMsg(type, text, rate, s) {
  const base = { type, text, rate, model: s.openaiTtsModel, voice: s.openaiVoice,
    key: `rt|${s.openaiTtsModel}|${s.openaiVoice}|${rate}|${text}` };
  let r = await toOffscreen(base);          // 先试缓存（不需要 key）
  if (r?.needKey) r = await toOffscreen({ ...base, ek: await getEphemeralKey(s) });
  if (!r?.ok) throw new Error(r?.error || "Realtime：offscreen 没有回应");
  return r;
}

// 朗读：Realtime / 云端 MP3，失败一律退回 Chrome 系统语音（并带回 warn 给卡片显示）
async function speak(text, rate) {
  const s = await getSettings();
  await stopAudio();
  const engine = pickTts(s);
  let warn = "";
  if (isRealtime(s)) {
    try {
      await realtimeMsg("rt-speak", text, rate, s);
      return { engine: "openai-realtime" };
    } catch (e) {
      warn = errText(e);
      console.warn(LOG, "realtime TTS failed, using system voice", e);
    }
  } else if (engine !== "system") {
    try {
      const b64 = await synth(text, rate, s);
      const r = await toOffscreen({ type: "play", b64 });
      if (!r?.ok) throw new Error(r?.error || "offscreen 播放没有回应");
      return { engine };
    } catch (e) {
      warn = errText(e);
      console.warn(LOG, "cloud TTS failed, using system voice", e);
    }
  }
  chrome.tts.speak(text, { lang: "en-US", rate, onEvent: (e) => { if (["end", "interrupted", "cancelled", "error"].includes(e.type)) notifyAudioEnded(); } });
  return { engine: "system", warn };
}

// =====================================================================
// 跟读评分
// =====================================================================
const EVAL_PROMPT = `你是严格但友善的美式英语发音教练，学生的母语是中文（台湾）。
你会收到：参考文本、参考美式音标、预期的连读方式，以及学生朗读这段文本的录音。
仔细听录音，与北美母语者的自然发音比较，只输出一个 JSON 对象（不要 markdown），格式：
{
 "overall": 0-100 的整数总分,
 "scores": {"accuracy": 0-100 音素准确度, "fluency": 0-100 流畅度, "linking": 0-100 连音自然度, "prosody": 0-100 重音与语调},
 "heard": "你听到学生实际念的英文（逐字）",
 "words": [ {"word":"有问题的单词或片段","expected":"/正确美式 IPA/","heard":"/学生实际发音的 IPA/","tip":"繁体中文的具体纠正方法（舌位、嘴型、气流）"} ],
 "linking": [ {"span":"连音片段","done":true 或 false,"tip":"繁中说明"} ],
 "patterns": [ {"category":"从以下选一个：th, v_w, l_n, r, final_consonant, vowel_length, ae_e, schwa, flap_t, linking, word_stress, sentence_stress, intonation, s_ed_ending, dark_l, nasal, other","tip":"这个系统性问题的繁中练习建议"} ],
 "summary": "两三句繁中总评：做得好的地方与最优先要改的一点",
 "drill": "一个针对最大问题的英文练习句"
}
评分要真实，不要灌水：母语者约 95，明显口音但可懂约 70，难以理解低于 50。
如果录音内容与参考文本明显不同或几乎没有声音，overall 给 0 并在 summary 说明。words 只列真正有问题的，最多 8 个。`;

function evalHint(text, ref) {
  return [
    "附上的音频就是学生朗读下面这段参考文本的录音，请直接听这段音频并评分，只输出 JSON。",
    `参考文本：${text}`,
    ref.standard && `参考美式音标：/${ref.standard}/`,
    ref.linked && `预期连读：/${ref.linked}/`,
    ref.linking?.length && `连音点：${ref.linking.map((l) => `${l.span}（${l.rule}）`).join("、")}`,
  ].filter(Boolean).join("\n");
}

async function evaluate(text, ref, wavB64) {
  const s = await getSettings();
  if (!s.openaiKey) throw new Error("跟读评分需要 OpenAI API Key（Claude 目前不支持音频输入）");
  const body = {
    model: s.evalModel,
    modalities: ["text"],
    messages: [
      { role: "system", content: EVAL_PROMPT },
      { role: "user", content: [
        { type: "input_audio", input_audio: { data: wavB64, format: "wav" } },
        { type: "text", text: evalHint(text, ref) },
      ] },
    ],
  };
  // 音频模型偶尔回「没听到录音」之类的纯文字：再试一次
  let last = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await openaiPost("chat/completions", s, body);
    if (!res.ok) throw await httpError("评分失败", res);
    last = (await res.json()).choices?.[0]?.message?.content || "";
    const result = extractJsonObject(last);
    if (result) return result;
  }
  throw Object.assign(new Error("模型说没有听到录音：" + last.slice(0, 120)), { noAudio: true });
}

// rec-stop 的结果太短 / 静音时，给使用者看的诊断讯息；可用则回 null
function recordingProblem(r) {
  if (r.seconds >= 0.5) return null;
  if (r.rawSeconds < 0.5) return `录音模块没有收到任何音频（录到 ${r.rawSeconds.toFixed(1)} 秒，AudioContext：${r.ctxState}）。请重新载入扩展再试。`;
  if (r.peak < 0.002) return `录到 ${r.rawSeconds.toFixed(1)} 秒但几乎全是静音（峰值 ${r.peak.toFixed(4)}）：Chrome 可能用了错误的麦克风，或 macOS 没允许 Chrome 使用麦克风。`;
  return `声音太短（${r.seconds.toFixed(1)} 秒，峰值 ${r.peak.toFixed(3)}），请念完整句再按结束。`;
}

async function handleRecStart(post) {
  try {
    const r = await toOffscreen({ type: "rec-start" });
    post({ type: "rec", state: r?.ok ? "recording" : "error", error: r?.error || (r ? undefined : "录音模块没有回应") });
  } catch (e) {
    console.warn(LOG, "rec-start failed", e);
    post({ type: "rec", state: "error", error: "无法启动录音：" + errText(e) });
  }
}

async function handleRecStop(msg, post) {
  const r = await chrome.runtime.sendMessage({ target: "offscreen", type: "rec-stop" }).catch((e) => ({ ok: false, error: errText(e) }));
  if (!r?.ok) return post({ type: "rec", state: "error", error: r?.error || "录音模块没有回应" });
  const problem = recordingProblem(r);
  if (problem) return post({ type: "rec", state: "error", error: problem });
  post({ type: "rec", state: "scoring" });
  try {
    console.log(LOG, "rec", { seconds: r.seconds, raw: r.rawSeconds, peak: r.peak, ctx: r.ctxState, kb: Math.round(r.b64.length * 0.75 / 1024) });
    const result = await evaluate(msg.text, msg.ref || {}, r.b64);
    post({ type: "score", result });
    FTStore.put("attempts", null, { ts: Date.now(), text: msg.text, overall: result.overall, scores: result.scores, patterns: result.patterns || [] });
  } catch (e) {
    console.warn(LOG, "evaluate failed", e);
    const info = ` （录音 ${r.seconds.toFixed(1)} 秒，峰值 ${r.peak?.toFixed(3)}，可按「▶ 我的录音」确认有没有声音）`;
    post({ type: "rec", state: "error", error: errText(e) + (e.noAudio ? info : "") });
  }
}

async function handleSpeak(msg, post) {
  try { post({ type: "speaking", ...(await speak(msg.text, msg.rate || 1)) }); }
  catch (e) { console.warn(LOG, "speak failed", e); post({ type: "error", message: errText(e) }); }
}

// =====================================================================
// 与 content script / 设定页的长连线（port "ft"）：一张卡片一条连线
// =====================================================================
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "ft") return;
  const ctrl = new AbortController();
  port.onDisconnect.addListener(() => { ctrl.abort(); cardPorts.delete(post); }); // 卡片关闭：中止进行中的大模型请求
  const post = (m) => {
    try { port.postMessage(m); portStats.posted++; return true; }
    catch (e) {
      portStats.failed++; portStats.lastError = `${m?.type}${m?.name ? " " + m.name : ""}: ${errText(e)}`;
      FTTrace.error("bg", lastEnrich?.traceId, `post ${m?.type} ${m?.name || ""} failed`, e);
      return false;
    }
  };

  cardPorts.add(post);
  const handlers = {
    warm: () => ensureOffscreen(),
    enrich: (msg) => handleEnrich(msg.text, post, ctrl.signal, msg.traceId || FTTrace.newId()),
    "rec-start": () => handleRecStart(post),
    "rec-stop": (msg) => handleRecStop(msg, post),
    "rec-stop-silent": () => chrome.runtime.sendMessage({ target: "offscreen", type: "rec-stop" }),
    "rec-play": () => toOffscreen({ type: "rec-play" }),
    speak: (msg) => handleSpeak(msg, post),
    stop: () => stopAudio(),
    pause: () => pauseAudio(true),
    resume: () => pauseAudio(false),
  };

  port.onMessage.addListener((msg) => {
    const handler = handlers[msg?.type];
    if (!handler) return console.warn(LOG, "unknown port message", msg?.type);
    Promise.resolve()
      .then(() => handler(msg))
      .catch((e) => { portStats.handlerError = `${msg.type}: ${errText(e)}`; FTTrace.error("bg", msg.traceId, `port "${msg.type}" handler failed`, e); });
  });
});
