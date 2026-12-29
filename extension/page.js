// FastTranslate 整页双语对照（日志前缀 [ft:page]）：每段英文下方插入繁中翻译。再执行一次即关闭。
(() => {
  const S = (self.__ftPage ??= { on: false });
  if (S.on) { S.off(); return; }
  S.on = true;

  const BLOCK = "p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,dd,dt,figcaption,caption,summary,div,section,article";
  const SKIP = "script,style,noscript,code,pre,kbd,samp,textarea,input,select,svg,math,button,[contenteditable=''],[contenteditable=true],.ft-bi,fast-translate-root,nav [role=menu]";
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
      if (c.innerText?.trim()) return false;
    }
    return true;
  }
  function candidates(rootEl) {
    const out = [];
    for (const el of rootEl.querySelectorAll(BLOCK)) {
      if (el.dataset.ftbi || el.closest(SKIP)) continue;
      if (!isLeafBlock(el)) continue;
      const text = el.innerText?.replace(/\s+/g, " ").trim();
      if (!text || text.length < 4 || text.length > 5000 || !FTBi.isEnglish(text)) continue;
      out.push(el);
    }
    return out;
  }

  const BATCH_SIZE = 12; // 每次送翻译的段落数
  const queue = new Set();
  let timer = 0;
  const io = new IntersectionObserver((ents) => {
    for (const e of ents) if (e.isIntersecting) { io.unobserve(e.target); queue.add(e.target); }
    clearTimeout(timer); timer = setTimeout(flush, 30);
  }, { rootMargin: "800px 0px" });

  async function flush() {
    const els = [...queue]; queue.clear();
    for (let i = 0; i < els.length; i += BATCH_SIZE) {
      const batch = els.slice(i, i + BATCH_SIZE).filter((el) => el.isConnected && !el.dataset.ftbi);
      if (!batch.length) continue;
      const texts = batch.map((el) => el.innerText.replace(/\s+/g, " ").trim());
      const spans = batch.map((el) => {
        el.dataset.ftbi = "1";
        const s = document.createElement("font");
        s.className = "ft-bi ft-wait"; s.textContent = "…";
        el.append(s); return s;
      });
      try {
        const out = await FTBi.translate(texts, { context: document.title });
        if (!S.on) return;
        spans.forEach((s, k) => { if (out[k]) { s.textContent = out[k]; s.classList.remove("ft-wait"); } else s.remove(); });
      } catch (e) {
        console.warn("[ft:page] translate failed", e);
        spans.forEach((s) => s.remove());
        batch.forEach((el) => delete el.dataset.ftbi);
        toast("翻译失败：" + e.message);
        return;
      }
    }
  }

  function scan(rootEl = document.body) { for (const el of candidates(rootEl)) io.observe(el); }

  // 动态载入的内容（无限捲动、SPA）
  let mt = 0;
  const mo = new MutationObserver((ms) => {
    if (ms.every((m) => [...m.addedNodes].every((n) => n.nodeType !== 1 || n.classList?.contains("ft-bi")))) return;
    clearTimeout(mt); mt = setTimeout(() => scan(), 400);
  });

  function toast(msg) {
    const t = document.createElement("div");
    t.textContent = msg;
    t.style.cssText = "position:fixed;z-index:2147483647;right:16px;bottom:16px;background:#1f2328;color:#fff;padding:8px 14px;border-radius:8px;font:13px -apple-system,'PingFang TC',sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3)";
    document.documentElement.append(t);
    setTimeout(() => t.remove(), 2200);
  }

  S.off = () => {
    S.on = false;
    io.disconnect(); mo.disconnect(); clearTimeout(timer); clearTimeout(mt);
    document.querySelectorAll(".ft-bi").forEach((n) => n.remove());
    document.querySelectorAll("[data-ftbi]").forEach((n) => delete n.dataset.ftbi);
    style.remove();
    toast("已关闭双语对照");
  };

  scan();
  mo.observe(document.body, { childList: true, subtree: true });
  toast("双语对照已开启（再按一次关闭）");
})();
