(() => {
  const S = (self.__ftPage ??= { on: false });
  if (S.on) {
    S.off();
    return;
  }
  S.on = true;

  const BLOCK =
    "p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,dd,dt,figcaption,caption,summary,div,section,article";
  const SKIP =
    "nav,[role=navigation],[role=menu],[role=menubar],[aria-hidden=true],script,style,noscript,code,pre,kbd,samp,textarea,input,select,svg,math,button,[contenteditable=''],[contenteditable=true],.ft-bi,fast-translate-root,nav [role=menu]";
  const BLOCK_TAGS = new Set(
    BLOCK.toUpperCase()
      .split(",")
      .concat([
        "UL",
        "OL",
        "TABLE",
        "TR",
        "TBODY",
        "FORM",
        "HEADER",
        "FOOTER",
        "MAIN",
        "ASIDE",
        "FIGURE",
        "HR",
      ]),
  );

  const style = document.createElement("style");
  style.textContent = `.ft-bi{display:block;margin:.25em 0 .1em;color:inherit;opacity:.78;font-size:.95em;line-height:1.55;
    font-family:-apple-system,"PingFang TC","Noto Sans TC",sans-serif;font-weight:inherit}
  .ft-bi.ft-wait{opacity:.35}
  h1>.ft-bi,h2>.ft-bi,h3>.ft-bi{font-size:.8em}`;
  document.head.append(style);

  function isLeafBlock(el) {
    for (const c of el.children)
      if (BLOCK_TAGS.has(c.tagName) || c.matches(BLOCK)) {
        if (c.textContent?.trim()) return false;
      }
    return true;
  }
  const overlapsTranslated = (el) =>
    !!(el.parentElement?.closest("[data-ftbi]") || el.querySelector("[data-ftbi]"));
  function candidates(rootEl) {
    const out = [];
    for (const el of rootEl.querySelectorAll(BLOCK)) {
      if (el.dataset.ftbi || el.closest(SKIP) || overlapsTranslated(el)) continue;
      if (!isLeafBlock(el)) continue;
      const text = el.innerText?.replace(/\s+/g, " ").trim();
      if (!FTBiQueue.shouldTranslate(text)) continue;
      out.push(el);
    }
    return out;
  }

  const ids = new WeakMap();
  const byId = new Map();
  let nextId = 0;
  const keyOf = (el) => {
    let k = ids.get(el);
    if (k == null) {
      k = ++nextId;
      ids.set(el, k);
      byId.set(k, el);
    }
    return k;
  };
  const textOf = (el) => el.innerText.replace(/\s+/g, " ").trim();
  let failed = false;
  let engine = "";
  const onEngine = (e) => {
    if (e !== engine) {
      engine = e;
      toast(`翻譯對照：使用${e}`);
    }
  };
  const BATCH_TIMEOUT_MS = 10000;
  const PAGE_CONCURRENCY = 10;
  const withTimeout = (p, ms) =>
    Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`逾时 ${ms / 1000}s`)), ms))]);
  const queue = FTBiQueue.createQueue({
    concurrency: PAGE_CONCURRENCY,
    maxItems: 8,
    maxChars: 2400,
    timeoutMs: BATCH_TIMEOUT_MS + 5000,
    run: async (items) => {
      const els = items
        .map((it) => byId.get(it.key))
        .filter((el) => el?.isConnected && !el.dataset.ftbi && !overlapsTranslated(el));
      if (!els.length || !S.on) return;
      const texts = els.map(textOf);
      const spans = els.map((el) => {
        io.unobserve(el);
        el.dataset.ftbi = "1";
        const s = document.createElement("font");
        s.className = "ft-bi ft-wait";
        s.textContent = "…";
        el.append(s);
        return s;
      });
      try {
        const out = await withTimeout(
          FTBi.translate(texts, { context: document.title, onEngine }),
          BATCH_TIMEOUT_MS,
        );
        if (!S.on) return;
        spans.forEach((s, k) => {
          if (out[k]) {
            s.textContent = out[k];
            s.classList.remove("ft-wait");
          } else s.remove();
        });
      } catch (e) {
        console.warn("[ft:page] translate failed", e);
        spans.forEach((s) => s.remove());
        if (!failed) {
          failed = true;
          toast("翻译失败：" + e.message);
          setTimeout(() => {
            failed = false;
          }, 5000);
        }
      }
    },
  });
  const io = new IntersectionObserver(
    (ents) => {
      const vh = innerHeight;
      for (const e of ents) {
        const k = keyOf(e.target);
        if (!e.isIntersecting) {
          queue.drop(k);
          continue;
        }
        const r = e.boundingClientRect;
        queue.add(k, textOf(e.target), r.bottom > 0 && r.top < vh ? 0 : 1);
      }
      queue.pump();
    },
    { rootMargin: "100% 0px" },
  );

  function scan(rootEl = document.body) {
    for (const el of candidates(rootEl)) io.observe(el);
  }

  let mt = 0;
  const mo = new MutationObserver((ms) => {
    if (ms.every((m) => [...m.addedNodes].every((n) => n.nodeType !== 1 || n.classList?.contains("ft-bi"))))
      return;
    clearTimeout(mt);
    mt = setTimeout(() => scan(), 400);
  });

  function toast(msg) {
    const t = document.createElement("div");
    t.textContent = msg;
    t.dataset.ftToast = "1";
    const bottom = 16 + 44 * document.querySelectorAll("[data-ft-toast]").length;
    t.style.cssText = `position:fixed;z-index:2147483647;right:16px;bottom:${bottom}px;background:#1f2328;color:#fff;padding:8px 14px;border-radius:8px;font:13px -apple-system,'PingFang TC',sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3)`;
    document.documentElement.append(t);
    setTimeout(() => t.remove(), 2200);
  }

  let dlNote = null;
  function downloadNote(text) {
    if (!text) {
      dlNote?.remove();
      dlNote = null;
      return;
    }
    if (!dlNote) {
      dlNote = document.createElement("div");
      dlNote.style.cssText =
        "position:fixed;z-index:2147483647;left:16px;bottom:16px;background:#1f2328;color:#fff;padding:8px 14px;border-radius:8px;font:13px -apple-system,'PingFang TC',sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3)";
      document.documentElement.append(dlNote);
    }
    dlNote.textContent = text;
  }
  const offDownload = FTBi.onDownload((ev) => {
    if (!S.on) return;
    if (ev.state === "need-gesture") downloadNote("翻譯對照：點一下網頁任意處，開始下載 Chrome 內建翻譯模型");
    else if (ev.state === "start" || ev.state === "progress")
      downloadNote(`正在下載 Chrome 翻譯模型（${ev.lang}）… ${ev.pct}%`);
    else {
      downloadNote("");
      if (ev.state !== "ready") return toast("Chrome 翻譯模型下載失敗");
      document.querySelectorAll("[data-ftbi]").forEach((el) => {
        if (!el.querySelector(":scope > .ft-bi")) delete el.dataset.ftbi;
      });
      scan();
    }
  });

  S.off = () => {
    S.on = false;
    offDownload();
    downloadNote("");
    io.disconnect();
    mo.disconnect();
    queue.clear();
    clearTimeout(mt);
    document.querySelectorAll(".ft-bi").forEach((n) => n.remove());
    document.querySelectorAll("[data-ftbi]").forEach((n) => delete n.dataset.ftbi);
    style.remove();
    toast("已關閉翻譯對照");
  };

  scan();
  mo.observe(document.body, { childList: true, subtree: true });
  toast("翻譯對照已開啟（再按一次關閉）");
})();
self.__ftPage.on;
