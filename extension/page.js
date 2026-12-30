// FastTranslate 整页双语对照（日志前缀 [ft:page]）：每段英文下方插入繁中翻译。再执行一次即关闭。
(() => {
  const S = (self.__ftPage ??= { on: false });
  if (S.on) { S.off(); return; }
  S.on = true;

  const BLOCK = "p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,dd,dt,figcaption,caption,summary,div,section,article";
  const SKIP = "nav,[role=navigation],[role=menu],[role=menubar],[aria-hidden=true],script,style,noscript,code,pre,kbd,samp,textarea,input,select,svg,math,button,[contenteditable=''],[contenteditable=true],.ft-bi,fast-translate-root,nav [role=menu]";
  const BLOCK_TAGS = new Set(BLOCK.toUpperCase().split(",").concat(["UL", "OL", "TABLE", "TR", "TBODY", "FORM", "HEADER", "FOOTER", "MAIN", "ASIDE", "FIGURE", "HR"]));

  const style = document.createElement("style");
  style.textContent = `.ft-bi{display:block;margin:.25em 0 .1em;color:inherit;opacity:.78;font-size:.95em;line-height:1.55;
    font-family:-apple-system,"PingFang TC","Noto Sans TC",sans-serif;font-weight:inherit}
  .ft-bi.ft-wait{opacity:.35}
  h1>.ft-bi,h2>.ft-bi,h3>.ft-bi{font-size:.8em}`;
  document.head.append(style);

  // 叶子区块：自己有英文文字，且里面没有其他区块元素
  function isLeafBlock(el) {
    for (const c of el.children) if (BLOCK_TAGS.has(c.tagName) || c.matches(BLOCK)) {
      if (c.textContent?.trim()) return false; // textContent：不受「尚未渲染 / content-visibility」影响
    }
    return true;
  }
  // 祖先或子孙已经翻过（或正在翻）：再翻就会出现两次译文
  const overlapsTranslated = (el) => !!(el.parentElement?.closest("[data-ftbi]") || el.querySelector("[data-ftbi]"));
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

  // 只翻译视窗内与附近（上下各一屏）的段落；视窗内优先。多段合并一个请求，最多 10 个请求同时进行
  const ids = new WeakMap(); const byId = new Map(); let nextId = 0;
  const keyOf = (el) => { let k = ids.get(el); if (k == null) { k = ++nextId; ids.set(el, k); byId.set(k, el); } return k; };
  const textOf = (el) => el.innerText.replace(/\s+/g, " ").trim();
  let failed = false;
  // 开始时与引擎改变时（例如本地 App 关掉 → 改用 OpenAI）提示目前用哪个翻译引擎
  let engine = "";
  const onEngine = (e) => { if (e !== engine) { engine = e; toast(`中英對照：使用${e}`); } };
  // 一批卡住（翻译器 / 背景没回应）就会永久占住并发名额，之后捲动的新内容都不会再翻：每批限时
  const BATCH_TIMEOUT_MS = 10000; // 本地翻译通常 < 1 s；超过 10 s 视为卡住，放弃
  const PAGE_CONCURRENCY = 10; // 最多同时 10 批（本地翻译免费；大模型另受背景的同时请求上限 10 约束）
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`逾时 ${ms / 1000}s`)), ms))]);
  const queue = FTBiQueue.createQueue({ concurrency: PAGE_CONCURRENCY, maxItems: 8, maxChars: 2400, timeoutMs: BATCH_TIMEOUT_MS + 5000, run: async (items) => {
    const els = items.map((it) => byId.get(it.key)).filter((el) => el?.isConnected && !el.dataset.ftbi && !overlapsTranslated(el));
    if (!els.length || !S.on) return;
    const texts = els.map(textOf); // 先取文字，再插入占位符
    const spans = els.map((el) => {
      io.unobserve(el); el.dataset.ftbi = "1";
      const s = document.createElement("font");
      s.className = "ft-bi ft-wait"; s.textContent = "…";
      el.append(s); return s;
    });
    try {
      const out = await withTimeout(FTBi.translate(texts, { context: document.title, onEngine }), BATCH_TIMEOUT_MS);
      if (!S.on) return;
      spans.forEach((s, k) => { if (out[k]) { s.textContent = out[k]; s.classList.remove("ft-wait"); } else s.remove(); });
    } catch (e) {
      console.warn("[ft:page] translate failed", e);
      spans.forEach((s) => s.remove());
      // 失败 / 逾时：直接放弃这几段（保留 data-ftbi，不重试），名额留给目前画面上的新请求
      if (!failed) { failed = true; toast("翻译失败：" + e.message); setTimeout(() => { failed = false; }, 5000); }
    }
  } });
  const io = new IntersectionObserver((ents) => {
    const vh = innerHeight;
    for (const e of ents) {
      const k = keyOf(e.target);
      if (!e.isIntersecting) { queue.drop(k); continue; } // 捲走了还没送出：取消
      const r = e.boundingClientRect;
      queue.add(k, textOf(e.target), r.bottom > 0 && r.top < vh ? 0 : 1);
    }
    queue.pump();
  }, { rootMargin: "100% 0px" });

  function scan(rootEl = document.body) { for (const el of candidates(rootEl)) io.observe(el); }

  // 动态载入的内容（无限捲动、SPA）
  let mt = 0;
  const mo = new MutationObserver((ms) => {
    if (ms.every((m) => [...m.addedNodes].every((n) => n.nodeType !== 1 || n.classList?.contains("ft-bi")))) return;
    clearTimeout(mt); mt = setTimeout(() => scan(), 400);
  });

  // 同时有好几个提示（开启 + 引擎）时往上叠，不互相盖住
  function toast(msg) {
    const t = document.createElement("div");
    t.textContent = msg;
    t.dataset.ftToast = "1";
    const bottom = 16 + 44 * document.querySelectorAll("[data-ft-toast]").length;
    t.style.cssText = `position:fixed;z-index:2147483647;right:16px;bottom:${bottom}px;background:#1f2328;color:#fff;padding:8px 14px;border-radius:8px;font:13px -apple-system,'PingFang TC',sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3)`;
    document.documentElement.append(t);
    setTimeout(() => t.remove(), 2200);
  }

  // Chrome 内建翻译模型下载（第一次点击网页时自动开始）：显示进度；完成后重新翻译之前失败的段落
  let dlNote = null;
  function downloadNote(text) {
    if (!text) { dlNote?.remove(); dlNote = null; return; }
    if (!dlNote) {
      dlNote = document.createElement("div");
      dlNote.style.cssText = "position:fixed;z-index:2147483647;left:16px;bottom:16px;background:#1f2328;color:#fff;padding:8px 14px;border-radius:8px;font:13px -apple-system,'PingFang TC',sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3)";
      document.documentElement.append(dlNote);
    }
    dlNote.textContent = text;
  }
  const offDownload = FTBi.onDownload((ev) => {
    if (!S.on) return;
    if (ev.state === "need-gesture") downloadNote("中英對照：點一下網頁任意處，開始下載 Chrome 內建翻譯模型");
    else if (ev.state === "start" || ev.state === "progress") downloadNote(`正在下載 Chrome 翻譯模型（${ev.lang}）… ${ev.pct}%`);
    else {
      downloadNote("");
      if (ev.state !== "ready") return toast("Chrome 翻譯模型下載失敗");
      // 之前没翻成的段落（有 data-ftbi 但没有译文）：重新排队
      document.querySelectorAll("[data-ftbi]").forEach((el) => { if (!el.querySelector(":scope > .ft-bi")) delete el.dataset.ftbi; });
      scan();
    }
  });

  S.off = () => {
    S.on = false;
    offDownload(); downloadNote("");
    io.disconnect(); mo.disconnect(); queue.clear(); clearTimeout(mt);
    document.querySelectorAll(".ft-bi").forEach((n) => n.remove());
    document.querySelectorAll("[data-ftbi]").forEach((n) => delete n.dataset.ftbi);
    style.remove();
    toast("已关闭中英对照");
  };

  scan();
  mo.observe(document.body, { childList: true, subtree: true });
  toast("中英对照已开启（再按一次关闭）");
})();
self.__ftPage.on; // executeScript 的回传值：目前是否开启

