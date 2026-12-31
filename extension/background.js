importScripts(
  "lib/util.js",
  "lib/trace.js",
  "lib/settings.js",
  "lib/store.js",
  "lib/backup.js",
  "lib/enrich.js",
  "lib/phon.js",
  "lib/lang.js",
  "lib/limiter.js",
  "lib/vendor/opencc-cn2t.js",
  "lib/zhtw.js",
  "lib/engine.js",
  "lib/oaclient.js",
  "bg/core.js",
  "bg/llm.js",
  "bg/translate.js",
  "bg/enrich.js",
  "bg/audio.js",
  "bg/shadowing.js",
);
FTTrace.captureGlobalErrors("bg");

ensureDict().catch((e) => console.warn(LOG, "dict load failed", errText(e)));
ensureOffscreen().catch((e) => console.warn(LOG, "offscreen preload failed", errText(e)));
warmLocalModel();
chrome.storage.onChanged.addListener((c) => {
  if (c.localModel) {
    resetTranslateCache();
    warmLocalModel();
  }
});

const createBackupAlarm = () => chrome.alarms.create("ft-backup", { periodInMinutes: 60, delayInMinutes: 1 });
chrome.alarms.get("ft-backup").then((a) => a || createBackupAlarm());
const backupIfDue = () => FTBackup.runIfDue().catch((e) => console.warn(LOG, "backup failed", e));
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "ft-backup") backupIfDue();
});
chrome.runtime.onStartup.addListener(backupIfDue);

function replyWith(promise, reply, toOk) {
  promise.then(
    (v) => reply({ ok: true, ...toOk(v) }),
    (e) => reply({ ok: false, error: errText(e) }),
  );
  return true;
}

const EXT_ORIGIN = chrome.runtime.getURL("");
const fromSelf = (sender) => sender?.id === chrome.runtime.id;
const fromExtPage = (sender) => fromSelf(sender) && String(sender.url || "").startsWith(EXT_ORIGIN);
const PRIVILEGED = new Set(["backup-now", "backup-restore", "ft-self-heal", "ft-custom-test"]);

const replyBiTranslate = (msg, reply) => {
  biTranslate(msg.texts, msg.context, msg.langs).then(
    (r) => reply({ ok: true, ...r }),
    (e) => reply({ ok: false, error: errText(e), noEngine: !!e.noEngine }),
  );
  return true;
};

const toTaiwan = (msg) =>
  getSettings().then((s) => (msg.force ? FTZh.toTaiwanDeep(msg.texts) : FTZh.localizeZh(msg.texts, s)));

const same = (v) => v;

const messageHandlers = {
  "backup-now": (msg, sender, reply) => replyWith(FTBackup.run(), reply, (stamp) => ({ stamp })),
  "backup-restore": (msg, sender, reply) =>
    replyWith(FTBackup.restore(msg.data).then(migrateSettings), reply, () => ({})),
  "bi-translate": (msg, sender, reply) => replyBiTranslate(msg, reply),
  "zh-tw": (msg, sender, reply) => replyWith(toTaiwan(msg), reply, (out) => ({ out })),
  "ft-engine-status": (msg, sender, reply) => replyWith(engineStatus(), reply, same),
  "ft-custom-test": (msg, sender, reply) => replyWith(testCustomEndpoint(msg), reply, same),
  "ft-prefetch": (msg) => {
    handlePrefetch(msg.text).catch((e) => console.warn(LOG, "prefetch failed", errText(e)));
  },
  "ft-prefetch-cancel": (msg) => cancelPrefetch(msg.text),
  "ft-warm": () => warmUp(),
  "ft-page-toggle": (msg, sender, reply) =>
    replyWith(toggleBilingualPage(sender.tab), reply, (on) => ({ on: !!on })),
  "ft-diag": (msg, sender, reply) => reply(diagnostics()),
  "ft-trace": (msg) => FTTrace.record(msg.ev),
  "ft-audio-ended": () => notifyAudioEnded(),
  "ft-debug-report": (msg, sender, reply) =>
    replyWith(debugReport(msg.card), reply, (report) => ({ report })),
  "ft-self-heal": (msg, sender, reply) => replyWith(selfHeal("manual"), reply, same),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!fromSelf(sender)) return;
  if (PRIVILEGED.has(msg?.type) && !fromExtPage(sender)) {
    console.warn(LOG, "rejected privileged message from", sender.url, msg.type);
    reply({ ok: false, error: "not allowed" });
    return;
  }
  if (!Object.hasOwn(messageHandlers, msg?.type)) return;
  return messageHandlers[msg.type](msg, sender, reply) === true ? true : undefined;
});

const SW_STARTED = Date.now();
const portStats = { posted: 0, failed: 0, lastError: "", handlerError: "" };
function diagnostics() {
  return {
    version: chrome.runtime.getManifest().version,
    upSec: Math.round((Date.now() - SW_STARTED) / 1000),
    dict: FTPhon.ready,
    ...enrichStatus(),
    port: { ...portStats },
  };
}

chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  const now = chrome.runtime.getManifest().version;
  if (reason === "update") console.log(LOG, `updated from ${previousVersion} to ${now}`);
  if (reason === "install")
    chrome.tabs
      .create({ url: chrome.runtime.getURL("welcome.html") })
      .catch((e) => console.warn(LOG, "open welcome failed", errText(e)));
  if (reason === "install" || reason === "update")
    selfHeal(reason).catch((e) => FTTrace.error("bg", null, "self-heal failed", e));
});

async function selfHeal(reason) {
  const done = [];
  if (await resetOffscreen()) done.push("offscreen closed");
  sectionCache.map.clear();
  audioCache.map.clear();
  clearEnrichJobs();
  if (reason !== "install") {
    await FTStore.clear("enrich");
    done.push("enrich cache cleared");
  }
  done.push(`settings fixed: ${(await migrateSettings()).join(", ") || "none"}`);
  await chrome.alarms.clear("ft-backup");
  await createBackupAlarm();
  done.push(`content scripts injected into ${await reinjectContentScripts()} tabs`);
  console.log(LOG, "self-heal", reason, done.join("; "));
  return { done };
}

async function migrateSettings() {
  const all = await chrome.storage.local.get(null);
  const { set: fix, remove } = FTSettings.migrate(all);
  for (const k of Object.keys(FT_DEFAULTS)) {
    if (!(k in all) || k in fix) continue;
    if (typeof all[k] !== typeof FT_DEFAULTS[k])
      fix[k] = /Key$/.test(k) && all[k] == null ? "" : FT_DEFAULTS[k];
  }
  if (Object.keys(fix).length) await chrome.storage.local.set(fix);
  if (remove.length) await chrome.storage.local.remove(remove);
  return [...Object.keys(fix), ...remove.map((k) => `-${k}`)];
}

async function reinjectContentScripts() {
  const cs = chrome.runtime.getManifest().content_scripts.find((c) => c.js.includes("content.js"));
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  const results = await Promise.allSettled(
    tabs.map((t) =>
      chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: cs.js }),
    ),
  );
  return results.filter((r) => r.status === "fulfilled").length;
}

async function debugReport(card) {
  const s = await getSettings();
  const { traces, errors } = await FTTrace.snapshot();
  const secrets = Object.entries(s)
    .filter(([k]) => /key$/i.test(k))
    .map(([, v]) => v);
  return FTUtil.redactSecrets(
    {
      version: chrome.runtime.getManifest().version,
      at: new Date().toISOString(),
      userAgent: navigator.userAgent,
      settings: s,
      diagnostics: diagnostics(),
      card: card || null,
      trace: card?.traceId ? traces.find((t) => t.id === card.traceId) || null : traces[0] || null,
      traces: traces.slice(0, 10),
      errors,
    },
    secrets,
  );
}

const isPdfUrl = (u) => /\.pdf($|[?#])/i.test(u || "");
const openPdfViewer = (u) =>
  chrome.tabs.create({ url: chrome.runtime.getURL("pdf.html") + "?file=" + encodeURIComponent(u) });

const PAGE_MENU_ON = "翻譯對照此網頁",
  PAGE_MENU_OFF = "關閉翻譯對照";
const bilingualTabs = new Set();
const setPageMenuTitle = (tabId) =>
  chrome.contextMenus.update(
    "ft-page",
    { title: bilingualTabs.has(tabId) ? PAGE_MENU_OFF : PAGE_MENU_ON },
    () => void chrome.runtime.lastError,
  );
chrome.tabs.onActivated.addListener(({ tabId }) => setPageMenuTitle(tabId));
chrome.tabs.onRemoved.addListener((tabId) => bilingualTabs.delete(tabId));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === "loading" && bilingualTabs.delete(tabId) && tab.active) setPageMenuTitle(tabId);
});

let menusBuilt = false;
function createMenus() {
  if (menusBuilt) return;
  menusBuilt = true;
  chrome.contextMenus.removeAll(() => {
    const logErr = () => {
      if (chrome.runtime.lastError) console.warn(LOG, "context menu", chrome.runtime.lastError.message);
    };
    chrome.contextMenus.create(
      { id: "ft-page", title: PAGE_MENU_ON, contexts: ["page", "selection", "frame"] },
      logErr,
    );
    chrome.contextMenus.create(
      {
        id: "ft-pdf",
        title: "FastTranslate：PDF 双语对照",
        contexts: ["page", "frame"],
        documentUrlPatterns: [
          "*://*/*.pdf",
          "*://*/*.pdf?*",
          "file:///*.pdf",
          "file:///*.PDF",
          "*://*/*.PDF",
        ],
      },
      logErr,
    );
    chrome.contextMenus.create(
      {
        id: "ft-pdf-link",
        title: "FastTranslate：用双语对照打开这个 PDF",
        contexts: ["link"],
        targetUrlPatterns: ["*://*/*.pdf", "*://*/*.pdf?*", "*://*/*.PDF"],
      },
      logErr,
    );
  });
}
chrome.runtime.onInstalled.addListener(createMenus);
chrome.runtime.onStartup.addListener(createMenus);
createMenus();

async function toggleBilingualPage(tab) {
  if (!tab?.id) return;
  if (isPdfUrl(tab.url)) return openPdfViewer(tab.url);
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["lib/lang.js", "lib/engine.js", "lib/bitrans.js", "lib/biqueue.js", "page.js"],
    });
    const on = !!res?.[0]?.result;
    if (on) bilingualTabs.add(tab.id);
    else bilingualTabs.delete(tab.id);
    setPageMenuTitle(tab.id);
    chrome.tabs.sendMessage(tab.id, { type: "ft-page-state", on }, { frameId: 0 }).catch(() => {});
    return on;
  } catch (e) {
    const ct = await fetch(tab.url, { method: "HEAD" })
      .then((r) => r.headers.get("content-type") || "")
      .catch(() => "");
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
  chrome.tabs.sendMessage(tab.id, { type: "ft-trigger" }).catch(() => {});
});

function portPoster(port, signal) {
  return (m) => {
    if (signal.aborted) return false;
    try {
      port.postMessage(m);
      portStats.posted++;
      return true;
    } catch (e) {
      portStats.failed++;
      portStats.lastError = `${m?.type}${m?.name ? " " + m.name : ""}: ${errText(e)}`;
      FTTrace.error("bg", enrichStatus().lastEnrich?.traceId, `post ${m?.type} ${m?.name || ""} failed`, e);
      return false;
    }
  };
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "ft" || !fromSelf(port.sender)) return;
  const ctrl = new AbortController();
  const post = portPoster(port, ctrl.signal);
  port.onDisconnect.addListener(() => {
    ctrl.abort();
    cardPorts.delete(post);
  });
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
      .catch((e) => {
        portStats.handlerError = `${msg.type}: ${errText(e)}`;
        FTTrace.error("bg", msg.traceId, `port "${msg.type}" handler failed`, e);
      });
  });
});
