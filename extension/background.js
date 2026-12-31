// FastTranslate background service worker
// 这个档案只负责接线：事件监听（讯息、长连线、右键选单、快捷键、安装/更新、alarm）、自我修复、除错报告
// 功能模组在 bg/：core（设定/日志/逾时）、llm（模型呼叫）、enrich（划词卡片区块）、audio（朗读/offscreen）、shadowing（跟读评分）
// 日志前缀 [ft:bg]：在 chrome://extensions → Service Worker 主控台搜寻即可定位
importScripts("lib/util.js", "lib/trace.js", "lib/settings.js", "lib/store.js", "lib/backup.js", "lib/enrich.js", "lib/phon.js", "lib/lang.js", "lib/limiter.js",
  "lib/vendor/opencc-cn2t.js", "lib/zhtw.js", "lib/engine.js", "lib/oaclient.js",
  "bg/core.js", "bg/llm.js", "bg/translate.js", "bg/enrich.js", "bg/audio.js", "bg/shadowing.js");
FTTrace.captureGlobalErrors("bg");

// =====================================================================
// 启动（service worker 每次被唤醒都会执行）：预载词典、offscreen（朗读）、本地翻译模型
// =====================================================================
ensureDict().catch((e) => console.warn(LOG, "dict load failed", errText(e)));
ensureOffscreen().catch((e) => console.warn(LOG, "offscreen preload failed", errText(e)));
warmLocalModel();
chrome.storage.onChanged.addListener((c) => { if (c.localModel) { resetTranslateCache(); warmLocalModel(); } });

// =====================================================================
// 每日自动备份（rolling 3 天）
// =====================================================================
// service worker 每次被唤醒都会执行这里：已有 alarm 就不要重建（重建会把排程往后推）
const createBackupAlarm = () => chrome.alarms.create("ft-backup", { periodInMinutes: 60, delayInMinutes: 1 });
chrome.alarms.get("ft-backup").then((a) => a || createBackupAlarm());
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

// 只接受本扩展自己的讯息（没有 externally_connectable；这里再确认 sender.id）。
// 会改写资料或设定的动作只给扩展页面（设定页/欢迎页）：content script 跑在任意网页上，不该能触发还原备份等
const EXT_ORIGIN = chrome.runtime.getURL("");
const fromSelf = (sender) => sender?.id === chrome.runtime.id;
const fromExtPage = (sender) => fromSelf(sender) && String(sender.url || "").startsWith(EXT_ORIGIN);
const PRIVILEGED = new Set(["backup-now", "backup-restore", "ft-self-heal", "ft-custom-test"]);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!fromSelf(sender)) return;
  if (PRIVILEGED.has(msg?.type) && !fromExtPage(sender)) {
    console.warn(LOG, "rejected privileged message from", sender.url, msg.type);
    reply({ ok: false, error: "not allowed" });
    return;
  }
  switch (msg?.type) {
    case "backup-now": return replyWith(FTBackup.run(), reply, (stamp) => ({ stamp }));
    case "backup-restore": return replyWith(FTBackup.restore(msg.data).then(migrateSettings), reply, () => ({}));
    case "bi-translate": biTranslate(msg.texts, msg.context, msg.langs).then((r) => reply({ ok: true, ...r }), (e) => reply({ ok: false, error: errText(e), noEngine: !!e.noEngine })); return true;
    // content 端（Chrome 内建翻译）的译文；force：内建翻译只给简体时，不论设定都要转成繁体
    case "zh-tw": return replyWith(getSettings().then((s) => (msg.force ? FTZh.toTaiwanDeep(msg.texts) : FTZh.localizeZh(msg.texts, s))), reply, (out) => ({ out }));
    case "ft-engine-status": return replyWith(engineStatus(), reply, (st) => st);
    case "ft-custom-test": return replyWith(testCustomEndpoint(msg), reply, (r) => r);
    case "ft-prefetch": handlePrefetch(msg.text).catch((e) => console.warn(LOG, "prefetch failed", errText(e))); return;
    case "ft-prefetch-cancel": cancelPrefetch(msg.text); return;
    case "ft-warm": warmUp(); return;
    case "ft-page-toggle": return replyWith(toggleBilingualPage(sender.tab), reply, (on) => ({ on: !!on })); // 网页上的浮动按钮
    case "ft-diag": reply(diagnostics()); return;
    case "ft-trace": FTTrace.record(msg.ev); return;
    case "ft-audio-ended": notifyAudioEnded(); return;
    case "ft-debug-report": return replyWith(debugReport(msg.card), reply, (report) => ({ report }));
    case "ft-self-heal": return replyWith(selfHeal("manual"), reply, (r) => r);
  }
});

// 卡片超时时回报背景程式状态，方便不开 DevTools 就能判断卡在哪里
const SW_STARTED = Date.now();
const portStats = { posted: 0, failed: 0, lastError: "", handlerError: "" }; // 卡片连线：送出/失败次数与最后错误
function diagnostics() {
  return { version: chrome.runtime.getManifest().version, upSec: Math.round((Date.now() - SW_STARTED) / 1000),
    dict: FTPhon.ready, ...enrichStatus(), port: { ...portStats } };
}


// =====================================================================
// 安装 / 更新：自我修复（不需要移除再载入扩展），并把新的 content script 注入已开启的分页（不用重新整理）
// =====================================================================
chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  const now = chrome.runtime.getManifest().version;
  if (reason === "update") console.log(LOG, `updated from ${previousVersion} to ${now}`);
  // 第一次安装：欢迎页（一键准备 Chrome 内建翻译模型）
  if (reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") }).catch((e) => console.warn(LOG, "open welcome failed", errText(e)));
  if (reason === "install" || reason === "update") selfHeal(reason).catch((e) => FTTrace.error("bg", null, "self-heal failed", e));
});

// 修复：关掉旧的 offscreen、清掉易变的缓存、修正设定值（保留金钥）、重建 alarm、重新注入 content script
async function selfHeal(reason) {
  const done = [];
  if (await resetOffscreen()) done.push("offscreen closed");
  sectionCache.map.clear(); audioCache.map.clear(); clearEnrichJobs();
  if (reason !== "install") { await FTStore.clear("enrich"); done.push("enrich cache cleared"); }
  done.push(`settings fixed: ${(await migrateSettings()).join(", ") || "none"}`);
  await chrome.alarms.clear("ft-backup");
  await createBackupAlarm();
  done.push(`content scripts injected into ${await reinjectContentScripts()} tabs`);
  console.log(LOG, "self-heal", reason, done.join("; "));
  return { done };
}

// 旧设定迁移（FTSettings.migrate：trEngine → localModel，删除已移除的 Claude / Google 设定），
// 再把型别不对的已知设定改回默认值（金钥除外，金钥只接受字串）
async function migrateSettings() {
  const all = await chrome.storage.local.get(null);
  const { set: fix, remove } = FTSettings.migrate(all);
  for (const k of Object.keys(FT_DEFAULTS)) {
    if (!(k in all) || k in fix) continue;
    if (typeof all[k] !== typeof FT_DEFAULTS[k]) fix[k] = /Key$/.test(k) && all[k] == null ? "" : FT_DEFAULTS[k];
  }
  if (Object.keys(fix).length) await chrome.storage.local.set(fix);
  if (remove.length) await chrome.storage.local.remove(remove);
  return [...Object.keys(fix), ...remove.map((k) => `-${k}`)];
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
  const { traces, errors } = await FTTrace.snapshot();
  const secrets = Object.entries(s).filter(([k]) => /key$/i.test(k)).map(([, v]) => v);
  // 整份报告深层遮罩：设定里的金钥只留长度；trace / 错误 / 卡片里若夹带金钥字串也会被换掉
  return FTUtil.redactSecrets({ version: chrome.runtime.getManifest().version, at: new Date().toISOString(), userAgent: navigator.userAgent,
    settings: s, diagnostics: diagnostics(), card: card || null,
    trace: card?.traceId ? traces.find((t) => t.id === card.traceId) || null : traces[0] || null, traces: traces.slice(0, 10), errors }, secrets);
}

// =====================================================================
// 双语对照：右键选单 / 快捷键
// =====================================================================
const isPdfUrl = (u) => /\.pdf($|[?#])/i.test(u || "");
const openPdfViewer = (u) => chrome.tabs.create({ url: chrome.runtime.getURL("pdf.html") + "?file=" + encodeURIComponent(u) });

const PAGE_MENU_ON = "翻譯對照此網頁", PAGE_MENU_OFF = "關閉翻譯對照"; // 任何非中文語言 → 繁中，不只英文
const bilingualTabs = new Set(); // 已开启整页中英对照的分页（右键选单显示「关闭」）
const setPageMenuTitle = (tabId) => chrome.contextMenus.update("ft-page", { title: bilingualTabs.has(tabId) ? PAGE_MENU_OFF : PAGE_MENU_ON }, () => void chrome.runtime.lastError);
chrome.tabs.onActivated.addListener(({ tabId }) => setPageMenuTitle(tabId));
chrome.tabs.onRemoved.addListener((tabId) => bilingualTabs.delete(tabId));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => { if (info.status === "loading" && bilingualTabs.delete(tabId) && tab.active) setPageMenuTitle(tabId); });

let menusBuilt = false; // 同一次 service worker 生命周期只建一次（避免启动与 onInstalled 同时建立 → 重复 id）
function createMenus() {
  if (menusBuilt) return;
  menusBuilt = true;
  chrome.contextMenus.removeAll(() => {
    const logErr = () => { if (chrome.runtime.lastError) console.warn(LOG, "context menu", chrome.runtime.lastError.message); };
    chrome.contextMenus.create({ id: "ft-page", title: PAGE_MENU_ON, contexts: ["page", "selection", "frame"] }, logErr);
    chrome.contextMenus.create({ id: "ft-pdf", title: "FastTranslate：PDF 双语对照", contexts: ["page", "frame"], documentUrlPatterns: ["*://*/*.pdf", "*://*/*.pdf?*", "file:///*.pdf", "file:///*.PDF", "*://*/*.PDF"] }, logErr);
    chrome.contextMenus.create({ id: "ft-pdf-link", title: "FastTranslate：用双语对照打开这个 PDF", contexts: ["link"], targetUrlPatterns: ["*://*/*.pdf", "*://*/*.pdf?*", "*://*/*.PDF"] }, logErr);
  });
}
// 每次 service worker 启动都重建（removeAll + create，可重复执行）：
// 只依赖 onInstalled / onStartup 时，某些更新 / 重新载入情况下右键选单会消失
chrome.runtime.onInstalled.addListener(createMenus);
chrome.runtime.onStartup.addListener(createMenus);
createMenus();

async function toggleBilingualPage(tab) {
  if (!tab?.id) return;
  if (isPdfUrl(tab.url)) return openPdfViewer(tab.url);
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["lib/lang.js", "lib/engine.js", "lib/bitrans.js", "lib/biqueue.js", "page.js"] });
    const on = !!res?.[0]?.result;
    if (on) bilingualTabs.add(tab.id); else bilingualTabs.delete(tab.id);
    setPageMenuTitle(tab.id);
    chrome.tabs.sendMessage(tab.id, { type: "ft-page-state", on }, { frameId: 0 }).catch(() => {}); // 同步网页上的浮动按钮
    return on;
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
// 与 content script / 设定页的长连线（port "ft"）：一张卡片一条连线
// =====================================================================
// 送讯息给卡片；回传是否送出。卡片已断线就不送（不算失败，避免诊断与错误纪录被关卡片的正常情况淹没）
function portPoster(port, signal) {
  return (m) => {
    if (signal.aborted) return false;
    try { port.postMessage(m); portStats.posted++; return true; }
    catch (e) {
      portStats.failed++; portStats.lastError = `${m?.type}${m?.name ? " " + m.name : ""}: ${errText(e)}`;
      FTTrace.error("bg", enrichStatus().lastEnrich?.traceId, `post ${m?.type} ${m?.name || ""} failed`, e);
      return false;
    }
  };
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "ft" || !fromSelf(port.sender)) return;
  const ctrl = new AbortController();
  const post = portPoster(port, ctrl.signal);
  port.onDisconnect.addListener(() => { ctrl.abort(); cardPorts.delete(post); }); // 卡片关闭：中止进行中的大模型请求
  cardPorts.add(post);
  const handlers = {
    warm: () => ensureOffscreen(),
    enrich: (msg) => handleEnrich(msg.text, post, ctrl.signal, msg.traceId || FTTrace.newId()),
    "rec-start": () => handleRecStart(post),
    "rec-stop": (msg) => handleRecStop(msg, post),
    "rec-stop-silent": () => stopRecording(),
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
