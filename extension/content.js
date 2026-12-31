(() => {
  const VERSION = chrome.runtime.getManifest().version;
  const prev = window.__fastTranslate;
  if (prev?.version === VERSION && prev.alive?.()) return;
  try {
    prev?.teardown?.();
  } catch {}
  const life = new AbortController();
  const CAP = { capture: true, signal: life.signal };
  const EMBED = document.documentElement.dataset.ftEmbed === "popup";
  const EMBED_CSS = `.card{position:static!important;width:100%!important;max-height:none!important;box-shadow:none!important;border:0!important;padding:4px 0!important}`;
  const T = (id, step, extra) => FTTrace.step("content", id, step, extra);
  const removeForeignHosts = () =>
    document.querySelectorAll("fast-translate-root:not([data-ft-live])").forEach((e) => e.remove());
  removeForeignHosts();
  const hostWatch = new MutationObserver(removeForeignHosts);
  hostWatch.observe(document.documentElement, { childList: true });
  window.__fastTranslate = {
    version: VERSION,
    alive: () => {
      try {
        return !!chrome.runtime?.id;
      } catch {
        return false;
      }
    },
    teardown: () => {
      life.abort();
      hostWatch.disconnect();
      cardResize?.disconnect();
      try {
        chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      } catch {}
      host?.remove();
    },
  };
  FTTrace.captureGlobalErrors("content", (where) => where.includes(chrome.runtime.getURL("")));

  FTBi.onDownload((ev) => {
    const me = current;
    if (!me || me.sec.tr !== "fallback" || me.translation) return;
    if (ev.state === "start" || ev.state === "progress") {
      me.error = "";
      me.status = `正在下載 Chrome 翻譯模型… ${ev.pct}%`;
      render();
    } else if (ev.state === "ready") {
      me.status = "";
      fetchLocalTranslation(me);
    }
  });
  const CHROME_TAG = "Chrome 內建";
  const noEngineMsg = (me) =>
    FTBi.builtinState() === "need-gesture"
      ? "Chrome 內建翻譯模型需要下載：點一下網頁任意處即可開始，完成後再選一次文字（或開啟課堂逐字稿 App / 設定 OpenAI API Key）。"
      : `${me.trError || "沒有可用的翻譯引擎"}。請開啟課堂逐字稿 App，或在設定頁填入 OpenAI API Key（此 Chrome 的內建翻譯也無法使用）。`;

  let warmed = 0;
  document.addEventListener(
    "mouseup",
    () => {
      if (Date.now() - warmed < 20000 || !getSelection()?.toString().trim()) return;
      warmed = Date.now();
      try {
        chrome.runtime.sendMessage({ type: "ft-warm" }).catch(() => {});
      } catch {}
    },
    CAP,
  );

  let host, root, port, current;
  const { CSS, cardHtml } = FTCardView;
  const {
    SECTIONS,
    applySection,
    newCardState,
    allSectionsDone,
    isRecBusy,
    speakingStatus,
    MIC_DENIED_MSG,
    diagnosisText,
  } = FTCardState;

  function ensureHost() {
    if (host?.isConnected) return;
    host = document.createElement("fast-translate-root");
    host.setAttribute("data-ft-live", VERSION);
    root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${CSS}${EMBED ? EMBED_CSS : ""}</style><div class="card" hidden></div><div class="dot" hidden title="FastTranslate"></div>`;
    ((EMBED && document.getElementById("ft-card-slot")) || document.documentElement).appendChild(host);
    root.querySelector(".card").addEventListener("mousedown", (e) => e.stopPropagation());
    const dot = root.querySelector(".dot");
    dot.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    dot.addEventListener("click", () => {
      dot.hidden = true;
      prefetchText = null;
      trigger("dot");
    });
  }

  const PREFETCH_DELAY_MS = 300;
  let prefetchText = null,
    prefetchTimer = 0;
  const normalizeSelection = (t) =>
    String(t || "")
      .replace(/\s+/g, " ")
      .trim();
  const sendBg = (msg) => {
    try {
      chrome.runtime.sendMessage(msg).catch(() => {});
    } catch {}
  };
  function cancelPrefetch() {
    clearTimeout(prefetchTimer);
    if (prefetchText) sendBg({ type: "ft-prefetch-cancel", text: prefetchText });
    prefetchText = null;
  }
  function schedulePrefetch(text) {
    cancelPrefetch();
    if (text.split(" ").length < 2) return;
    prefetchTimer = setTimeout(() => {
      if (normalizeSelection(getSelection()?.toString()) !== text) return;
      prefetchText = text;
      sendBg({ type: "ft-prefetch", text });
    }, PREFETCH_DELAY_MS);
  }
  const hideDot = () => {
    cancelPrefetch();
    if (root) root.querySelector(".dot").hidden = true;
  };
  document.addEventListener(
    "mouseup",
    (e) => {
      if (host && e.composedPath().includes(host)) return;
      setTimeout(() => {
        const sel = getSelection();
        const text = sel?.toString().trim();
        if (!text || !/[A-Za-z]/.test(text) || !sel.rangeCount) return hideDot();
        const rects = sel.getRangeAt(0).getClientRects();
        const r = rects[rects.length - 1] || sel.getRangeAt(0).getBoundingClientRect();
        if (!r || (!r.width && !r.height)) return hideDot();
        ensureHost();
        const dot = root.querySelector(".dot");
        dot.style.left = Math.min(r.right + 4, innerWidth - 20) + "px";
        dot.style.top = Math.max(4, r.top - 12) + "px";
        dot.hidden = false;
        schedulePrefetch(normalizeSelection(text));
      }, 10);
    },
    CAP,
  );
  document.addEventListener(
    "mousedown",
    (e) => {
      if (!host || !e.composedPath().includes(host)) hideDot();
    },
    CAP,
  );
  document.addEventListener("keydown", hideDot, CAP);
  addEventListener("scroll", hideDot, CAP);

  function close() {
    if (!current) return;
    if (current.rec === "recording") port?.postMessage({ type: "rec-stop-silent" });
    port?.postMessage({ type: "stop" });
    port?.disconnect();
    port = null;
    current = null;
    root.querySelector(".card").hidden = true;
  }
  if (!EMBED)
    document.addEventListener(
      "mousedown",
      (e) => {
        if (current && !e.composedPath().includes(host)) close();
      },
      CAP,
    );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") close();
    },
    CAP,
  );

  const speak = (text, rate) => {
    if (current?.paused) {
      current.paused = false;
      render();
    }
    port?.postMessage({ type: "speak", text, rate: rate ?? current.rate });
  };

  const MIC_TIMEOUT_MS = 15000;
  function toggleShadowing(c) {
    if (c.rec === "recording") {
      port?.postMessage({ type: "rec-stop", text: c.text, ref: { ...(c.ipa || {}), linking: c.linking } });
      return;
    }
    if (c.rec === "starting" || c.rec === "scoring") return;
    c.score = null;
    c.rec = "starting";
    render();
    port?.postMessage({ type: "rec-start" });
    setTimeout(() => {
      if (current !== c || c.rec !== "starting") return;
      c.rec = "error";
      c.recError =
        "麦克风没有回应：请到设定页按「授权麦克风」，并确认 macOS「系统设置 → 隐私与安全性 → 麦克风」已允许 Chrome。";
      render();
    }, MIC_TIMEOUT_MS);
  }

  function bindSectionToggle(card, c, cls, key) {
    card.querySelector(`details.${cls}`)?.addEventListener("toggle", (e) => {
      if (c[key] === e.target.open) return;
      c[key] = e.target.open;
      chrome.storage.local
        .set({ [key]: c[key] })
        .catch((err) => console.warn(`[ft:content] save ${key} failed`, err));
      render();
    });
  }

  async function copyDebugReport(c, msgEl) {
    try {
      const card0 = {
        traceId: c.traceId,
        timeline: c.timeline,
        rx: c.rx,
        error: c.error,
        sections: c.sec,
        textLength: c.text.length,
        page: location.origin,
      };
      const r = await chrome.runtime.sendMessage({ type: "ft-debug-report", card: card0 });
      await navigator.clipboard.writeText(
        JSON.stringify(r?.report || { error: r?.error || "背景程式没有回应", card: card0 }, null, 2),
      );
      if (msgEl) msgEl.textContent = "已複製 ✓";
    } catch (e) {
      if (msgEl) msgEl.textContent = "複製失敗：" + e.message;
    }
  }

  function bindCardEvents(card, c) {
    const on = (sel, fn) => card.querySelectorAll(sel).forEach((el) => (el.onclick = (e) => fn(el, e)));
    on(".play", () => speak(c.text));
    on(".stop", () => {
      port?.postMessage({ type: "stop" });
      if (c.paused) {
        c.paused = false;
        render();
      }
    });
    bindSectionToggle(card, c, "link", "linkOpen");
    bindSectionToggle(card, c, "vocab", "vocabOpen");
    on(".pause", () => {
      c.paused = !c.paused;
      port?.postMessage({ type: c.paused ? "pause" : "resume" });
      render();
    });
    on(".x", close);
    on(".dbg-copy", () => copyDebugReport(c, card.querySelector(".dbg-msg")));
    on(".shadow", () => toggleShadowing(c));
    on(".myrec", () => port?.postMessage({ type: "rec-play" }));
    on(".ref", () => speak(c.text));
    on(".rate", (el) => {
      c.rate = +el.dataset.r;
      render();
      speak(c.text);
    });
    on(".lk, .wk", (el, e) => {
      e.preventDefault();
      speak(c.linking[+el.dataset.i].span);
    });
    on("[data-w]", (el) => {
      const w = c.words[+el.dataset.w];
      speak(w.lemma || w.word, 0.85);
    });
    on("[data-say]", (el) => speak(el.dataset.say));
  }

  function render() {
    const c = current;
    const card = root.querySelector(".card");
    card.innerHTML = cardHtml(c);
    bindCardEvents(card, c);
    placeCard();
  }

  const MARGIN = 8,
    GAP = 8;
  let anchor = null,
    cardResize = null;
  function placeCard() {
    if (EMBED) return;
    const card = root?.querySelector(".card");
    if (!card || card.hidden || !anchor) return;
    const vw = innerWidth,
      vh = innerHeight;
    card.style.maxHeight = vh - 2 * MARGIN + "px";
    card.style.bottom = "";
    const w = card.offsetWidth,
      h = card.offsetHeight;
    card.style.left = Math.max(MARGIN, Math.min(anchor.left, vw - w - MARGIN)) + "px";
    const below = anchor.bottom + GAP,
      above = anchor.top - GAP - h;
    let top;
    if (below + h <= vh - MARGIN) top = below;
    else if (above >= MARGIN) top = above;
    else top = Math.max(MARGIN, Math.min(below, vh - MARGIN - h));
    card.style.top = top + "px";
  }
  function position(rect) {
    const card = root.querySelector(".card");
    card.hidden = false;
    anchor = { left: rect.left, top: rect.top, bottom: rect.bottom };
    if (cardResize?.target !== card) {
      cardResize?.disconnect();
      cardResize = new ResizeObserver(placeCard);
      cardResize.observe(card);
      cardResize.target = card;
    }
    placeCard();
  }
  addEventListener("resize", placeCard, CAP);
  addEventListener("scroll", placeCard, CAP);

  const SECTION_TIMEOUT_MS = 15000;

  function applyFallback(me, name) {
    const d = me.localData;
    if (name === "tr") {
      me.translation = me.localTranslation || "";
      me.trEngine = me.translation ? CHROME_TAG : "";
      if (!me.builtinStarted) {
        me.builtinStarted = true;
        fetchLocalTranslation(me);
      }
    } else if (name === "ipa") me.ipa = d?.ipa || null;
    else if (name === "link") me.linking = d?.linking || [];
    else if (name === "vocab") me.words = (d?.words || []).map((w) => ({ ...w, senses: [], pick: 0 }));
    me.sec[name] = "fallback";
  }

  function applySectionFailure(me, m) {
    applyFallback(me, m.name);
    if (m.name === "tr" && m.noEngine) {
      me.trError = m.message;
      if (me.builtinDone && !me.translation) me.error = noEngineMsg(me);
    } else if (m.offline) me.offline = true;
    else if (!me.error) me.error = m.message;
  }

  function onSection(me, m, t0) {
    if (m.failed) applySectionFailure(me, m);
    else applySection(me, m.name, m.data);
    if (allSectionsDone(me))
      me.status = `${Math.round(performance.now() - t0)} ms${m.cached ? "（缓存）" : ""}`;
    return true;
  }

  const portMessageHandlers = {
    local: (me, m) => {
      me.localData = m.data;
      return false;
    },
    section: onSection,
    "audio-ended": (me) => {
      if (!me.paused) return false;
      me.paused = false;
      return true;
    },
    speaking: (me, m) => {
      me.status = speakingStatus(m);
      if (m.warn && navigator.onLine) me.error = m.warn;
      return true;
    },
    rec: (me, m) => {
      me.rec = m.state;
      me.recError = m.error === "MIC_DENIED" ? MIC_DENIED_MSG : m.error;
      return true;
    },
    score: (me, m) => {
      me.rec = null;
      me.score = m.result;
      return true;
    },
  };

  function handlePortMessage(me, m, t0) {
    if (!Object.hasOwn(portMessageHandlers, m.type)) {
      console.warn("[ft:content] unknown port message", m.type);
      return;
    }
    if (portMessageHandlers[m.type](me, m, t0)) render();
  }

  function handlePortDisconnect(me) {
    port = null;
    if (!allSectionsDone(me)) {
      SECTIONS.filter((n) => me.sec[n] === "loading").forEach((n) => applyFallback(me, n));
      me.error = "与扩展背景程序的连线中断，请再试一次。";
    }
    if (isRecBusy(me)) {
      me.rec = "error";
      me.recError = "连线中断，请再试一次。";
    }
    render();
  }

  function connectPort(me, t0) {
    try {
      port = chrome.runtime.connect({ name: "ft" });
    } catch (e) {
      console.warn("[ft:content] connect failed", e);
      SECTIONS.forEach((n) => (me.sec[n] = "fallback"));
      me.error = "FastTranslate 已更新，请重新整理此页后再试。";
      render();
      return false;
    }
    port.onDisconnect.addListener(() => {
      if (current === me) handlePortDisconnect(me);
    });
    port.onMessage.addListener((m) => {
      me.rx.received++;
      const label = `recv ${m?.type}${m?.name ? " " + m.name : ""}${m?.failed ? " (failed)" : ""}`;
      if (current !== me) {
        me.rx.ignored++;
        me.rx.why = "卡片已换新";
        step(me, `${label} ignored`, { reason: me.rx.why });
        return;
      }
      step(me, label);
      try {
        handlePortMessage(me, m, t0);
      } catch (e) {
        me.rx.errors++;
        me.rx.why = `${m?.type} ${m?.name || ""}: ${e.message}`;
        me.timeline.push(FTTrace.error("content", me.traceId, `${label} handler error`, e));
        render();
      }
    });
    step(me, "port connected");
    return true;
  }

  async function fetchLocalTranslation(me) {
    let out = null;
    try {
      out = await FTBi.translateBuiltin(me.text, FTLang.guess(me.text).replace(/^auto$/, "en"));
    } catch (e) {
      console.warn("[ft:content] built-in translate failed", e);
    }
    if (current !== me) return;
    me.builtinDone = true;
    me.localTranslation = out || "";
    if (me.sec.tr !== "fallback" || me.translation) return;
    if (out) {
      me.translation = out;
      me.trEngine = CHROME_TAG;
      me.status = "";
    } else if (FTBi.builtinState() === "downloading") return;
    else if (!me.error) me.error = noEngineMsg(me);
    render();
  }

  const step = (me, name, extra) => {
    me.timeline.push(T(me.traceId, name, extra));
    if (me.timeline.length > 60) me.timeline.shift();
  };

  function onWatchdog(me) {
    if (current !== me || allSectionsDone(me)) return;
    const late = SECTIONS.filter((n) => me.sec[n] === "loading");
    step(me, "watchdog timeout", { late: late.join(",") });
    me.timedOut = true;
    late.forEach((n) => applyFallback(me, n));
    if (!me.error) me.error = `部分结果超时（${late.join("、")}），已改用本地结果。`;
    render();
    appendDiagnostics(me);
  }

  async function appendDiagnostics(me) {
    let d = null;
    try {
      const diag = chrome.runtime.sendMessage({ type: "ft-diag" });
      d = await Promise.race([diag, new Promise((r) => setTimeout(() => r(null), 2000))]);
    } catch (e) {
      if (current === me) {
        me.error += ` 〔诊断失败：${e.message}〕`;
        render();
      }
      return;
    }
    if (current !== me) return;
    me.error += diagnosisText(d, me);
    render();
  }

  function loadCardOptions(me) {
    chrome.storage.local
      .get({ debugMode: false, showWeak: true, vocabOpen: true, linkOpen: true })
      .then((r) => {
        if (current !== me) return;
        me.debug = !!r.debugMode;
        me.showWeak = r.showWeak !== false;
        me.vocabOpen = r.vocabOpen !== false;
        me.linkOpen = r.linkOpen !== false;
        render();
      })
      .catch((e) => console.warn("[ft:content] load card options failed", e));
  }

  async function trigger(via = "") {
    const sel = getSelection();
    const text = normalizeSelection(sel?.toString());
    if (!text) return;
    const rect = sel.rangeCount
      ? sel.getRangeAt(0).getBoundingClientRect()
      : { left: 20, bottom: 20, top: 20 };
    startCard(text, rect, via);
  }

  function startCard(text, rect, via) {
    const t0 = performance.now();
    ensureHost();
    close();
    const me = (current = newCardState(text));
    me.traceId = FTTrace.newId();
    step(me, "trigger", { via, text: FTTrace.clip(text) });
    loadCardOptions(me);
    position(rect);
    render();
    if (!connectPort(me, t0)) return;
    port.postMessage({ type: "enrich", text, traceId: me.traceId });
    step(me, "enrich sent");
    setTimeout(() => onWatchdog(me), SECTION_TIMEOUT_MS);
  }

  function onRuntimeMessage(msg) {
    if (msg.type === "ft-trigger" && getSelection()?.toString().trim()) {
      prefetchText = null;
      hideDot();
      trigger("alt-t");
    }
  }
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  if (EMBED)
    window.FTPopup = {
      translate: (text) => {
        const t = normalizeSelection(text);
        if (t) startCard(t, { left: 0, top: 0, bottom: 0 }, "popup");
      },
    };
})();
