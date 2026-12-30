// FastTranslate content script（日志前缀 [ft:content]）：取得选取文字、本地即时翻译、显示卡片（Shadow DOM）、跟读评分
(() => {
  // 可重复注入：扩展更新后 background 会把新版注入已开启的分页。同版本且仍连线 → 不重复；否则拆掉旧的再启动
  const VERSION = chrome.runtime.getManifest().version;
  const prev = window.__fastTranslate;
  if (prev?.version === VERSION && prev.alive?.()) return;
  try { prev?.teardown?.(); } catch { /* 旧版已失效 */ }
  const life = new AbortController();
  const CAP = { capture: true, signal: life.signal };
  // 嵌入模式：扩展图示的弹出窗口（popup.html）把卡片直接放在页面里，不浮动、点别处不关闭
  const EMBED = document.documentElement.dataset.ftEmbed === "popup";
  const EMBED_CSS = `.card{position:static!important;width:100%!important;max-height:none!important;box-shadow:none!important;border:0!important;padding:4px 0!important}`;
  const T = (id, step, extra) => FTTrace.step("content", id, step, extra);
  // 旧版（无法拆除的孤儿 content script）建立的卡片元素：一律移除，免得出现两个小圆点
  const removeForeignHosts = () => document.querySelectorAll("fast-translate-root:not([data-ft-live])").forEach((e) => e.remove());
  removeForeignHosts();
  const hostWatch = new MutationObserver(removeForeignHosts);
  hostWatch.observe(document.documentElement, { childList: true });
  window.__fastTranslate = {
    version: VERSION,
    alive: () => { try { return !!chrome.runtime?.id; } catch { return false; } },
    teardown: () => { life.abort(); hostWatch.disconnect(); cardResize?.disconnect(); try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch { /* */ } host?.remove(); },
  };
  FTTrace.captureGlobalErrors("content", (where) => where.includes(chrome.runtime.getURL("")));

  // Chrome 内建翻译（Translator API，离线可用）：引擎链的最后手段（本地 App 与 OpenAI 都不能用时）；与双语对照共用 lib/bitrans.js
  // 只有背景引擎都失败时才用（才会下载）；下载进度显示在卡片上，下载完成自动补上译文
  FTBi.onDownload((ev) => {
    const me = current;
    if (!me || me.sec.tr !== "fallback" || me.translation) return;
    if (ev.state === "start" || ev.state === "progress") { me.error = ""; me.status = `正在下載 Chrome 翻譯模型… ${ev.pct}%`; render(); }
    else if (ev.state === "ready") { me.status = ""; fetchLocalTranslation(me); }
  });
  const CHROME_TAG = "Chrome 內建";
  const noEngineMsg = (me) => FTBi.builtinState() === "need-gesture"
    ? "Chrome 內建翻譯模型需要下載：點一下網頁任意處即可開始，完成後再選一次文字（或開啟課堂逐字稿 App / 設定 OpenAI API Key）。"
    : `${me.trError || "沒有可用的翻譯引擎"}。請開啟課堂逐字稿 App，或在設定頁填入 OpenAI API Key（此 Chrome 的內建翻譯也無法使用）。`;

  // 选取文字时预热（启动本地词典）
  let warmed = 0;
  document.addEventListener("mouseup", () => {
    if (Date.now() - warmed < 20000 || !getSelection()?.toString().trim()) return;
    warmed = Date.now();
    // 没有人回覆会 reject；扩展重新载入后 chrome.runtime 也会直接 throw
    try { chrome.runtime.sendMessage({ type: "ft-warm" }).catch(() => {}); } catch {}
  }, CAP);

  // ---------- UI ----------
  let host, root, port, current;
  const esc = FTUtil.escapeHtml;
  const NUM = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮";

  const CSS = `
  :host{all:initial}
  .card{position:fixed;z-index:2147483647;box-sizing:border-box;width:460px;max-height:72vh;overflow:auto;background:#fff;color:#1f2328;
    font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang TC","Segoe UI",sans-serif;border-radius:12px;
    box-shadow:0 12px 40px rgba(0,0,0,.22),0 0 0 1px rgba(0,0,0,.06);padding:12px 14px}
  @media (prefers-color-scheme:dark){.card{background:#1e1f22;color:#e6e6e6}.sec{border-color:#333!important}.muted{color:#9aa!important}
    .btn{background:#2b2d31!important;color:#ddd!important;border-color:#3a3c42!important}.score{background:#26282c!important}}
  .bar{display:flex;gap:6px;align-items:center;margin-bottom:8px;flex-wrap:wrap}
  .btn{border:1px solid #d0d7de;background:#f6f8fa;color:#1f2328;border-radius:6px;padding:3px 9px;font-size:13px;cursor:pointer}
  .btn:hover{filter:brightness(.95)} .btn.on{background:#0969da!important;color:#fff!important;border-color:#0969da!important}
  .btn.rec{background:#cf222e!important;color:#fff!important;border-color:#cf222e!important}
  .x{margin-left:auto}
  .sec{border-top:1px solid #eaeef2;padding-top:8px;margin-top:8px}
  .h{font-size:12px;font-weight:600;color:#57606a;margin-bottom:4px;letter-spacing:.03em}
  .muted{color:#6e7781;font-size:12px}
  .tr{font-size:15px}
  .ipa{font-family:"Lucida Sans Unicode","Charis SIL","Doulos SIL",serif}
  .lk{margin:3px 0;cursor:pointer} .wk{cursor:pointer} .weak{margin:3px 0} .lk:hover{background:rgba(9,105,218,.08);border-radius:4px}
  .tag{display:inline-block;font-size:11px;padding:0 6px;border-radius:9px;background:#ddf4ff;color:#0550ae;margin-right:4px}
  .tag.local{background:#eee;color:#666}
  .w{margin:6px 0} .w b{font-size:15px} .spk{cursor:pointer;margin-left:4px}
  .err{color:#cf222e;font-size:13px}
  .ph{color:#6e7781;font-size:12px;min-height:1.5em}
  details.senses{font-size:12px;color:#6e7781} details.senses summary{cursor:pointer}
  .score{background:#f6f8fa;border-radius:8px;padding:8px 10px;margin-top:6px}
  .big{font-size:28px;font-weight:700;margin-right:10px}
  .bars span{display:inline-block;margin-right:10px;font-size:12px}
  .bad{color:#cf222e} .good{color:#1a7f37}
  .spin{display:inline-block;width:10px;height:10px;border:2px solid #0969da;border-right-color:transparent;border-radius:50%;animation:r .7s linear infinite;vertical-align:-1px}
  @keyframes r{to{transform:rotate(360deg)}}
  .dot{position:fixed;z-index:2147483647;width:14px;height:14px;border-radius:50%;background:#0969da;
    box-shadow:0 1px 4px rgba(0,0,0,.35),0 0 0 2px #fff;cursor:pointer;transition:transform .1s}
  .dot:hover{transform:scale(1.35)}`;

  function ensureHost() {
    if (host?.isConnected) return;
    host = document.createElement("fast-translate-root");
    host.setAttribute("data-ft-live", VERSION);
    root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${CSS}${EMBED ? EMBED_CSS : ""}</style><div class="card" hidden></div><div class="dot" hidden title="FastTranslate"></div>`;
    (EMBED && document.getElementById("ft-card-slot") || document.documentElement).appendChild(host);
    root.querySelector(".card").addEventListener("mousedown", (e) => e.stopPropagation());
    const dot = root.querySelector(".dot");
    dot.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); }); // 保留选取
    dot.addEventListener("click", () => { dot.hidden = true; prefetchText = null; trigger("dot"); }); // 预取由卡片接手，不取消
  }

  // ---------- 选取后出现小圆点，点一下打开卡片 ----------
  // 预取：小圆点出现、选取 ≥2 个词且 300 ms 内没变 → 请 background 先开始分析；选取改变就取消
  const PREFETCH_DELAY_MS = 300;
  let prefetchText = null, prefetchTimer = 0;
  const normalizeSelection = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const sendBg = (msg) => { try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch { /* 扩展已重新载入 */ } };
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
  const hideDot = () => { cancelPrefetch(); if (root) root.querySelector(".dot").hidden = true; };
  document.addEventListener("mouseup", (e) => {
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
  }, CAP);
  document.addEventListener("mousedown", (e) => { if (!host || !e.composedPath().includes(host)) hideDot(); }, CAP);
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
  if (!EMBED) document.addEventListener("mousedown", (e) => { if (current && !e.composedPath().includes(host)) close(); }, CAP);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); }, CAP);

  const speak = (text, rate) => {
    if (current?.paused) { current.paused = false; render(); } // 新的朗读：暂停状态归零
    port?.postMessage({ type: "speak", text, rate: rate ?? current.rate });
  };

  function scoreHtml(c) {
    if (c.rec === "recording") return `<div class="score"><span class="spin" style="border-color:#cf222e;border-right-color:transparent"></span> 录音中… 念完后按「⏹ 结束跟读」</div>`;
    if (c.rec === "starting") return `<div class="score"><span class="spin"></span> 正在启动麦克风…</div>`;
    if (c.rec === "scoring") return `<div class="score"><span class="spin"></span> 正在评分…</div>`;
    if (c.rec === "error") return `<div class="score err">${esc(c.recError)}
      <div style="margin-top:6px"><button class="btn myrec">▶ 我的录音</button></div></div>`;
    const r = c.score;
    if (!r) return "";
    const s = r.scores || {};
    const col = (v) => (v >= 85 ? "good" : v < 65 ? "bad" : "");
    return `<div class="score">
      <div><span class="big ${col(r.overall)}">${esc(r.overall)}</span>
        <span class="bars"><span>准确 <b class="${col(s.accuracy)}">${esc(s.accuracy)}</b></span><span>流畅 <b class="${col(s.fluency)}">${esc(s.fluency)}</b></span>
        <span>连音 <b class="${col(s.linking)}">${esc(s.linking)}</b></span><span>重音语调 <b class="${col(s.prosody)}">${esc(s.prosody)}</b></span></span></div>
      <div style="margin:4px 0">${esc(r.summary)}</div>
      ${r.heard ? `<div class="muted">听到：${esc(r.heard)}</div>` : ""}
      ${(r.words || []).map((w) => `<div class="w"><b class="bad">${esc(w.word)}</b> <span class="spk" data-say="${esc(w.word)}">🔊</span>
          正确 <span class="ipa">${esc(w.expected)}</span> · 你的 <span class="ipa bad">${esc(w.heard)}</span>
          <div>${esc(w.tip)}</div></div>`).join("")}
      ${(r.linking || []).filter((l) => !l.done).map((l) => `<div class="w">连音 <b>${esc(l.span)}</b> <span class="spk" data-say="${esc(l.span)}">🔊</span> <span class="muted">${esc(l.tip)}</span></div>`).join("")}
      ${(r.patterns || []).map((p) => `<div class="w"><span class="tag">${esc(p.category)}</span>${esc(p.tip)}</div>`).join("")}
      ${r.drill ? `<div class="w">练习句：<b>${esc(r.drill)}</b> <span class="spk" data-say="${esc(r.drill)}">🔊</span></div>` : ""}
      <div style="margin-top:6px"><button class="btn myrec">▶ 我的录音</button> <button class="btn ref">▶ 标准发音</button></div>
    </div>`;
  }

  function toolbarHtml(c) {
    const recording = c.rec === "recording";
    return `<div class="bar">
        <button class="btn play">🔊 朗读</button>
        <button class="btn rate ${c.rate === 0.75 ? "on" : ""}" data-r="0.75">0.75x</button>
        <button class="btn rate ${c.rate === 1 ? "on" : ""}" data-r="1">1x</button>
        <button class="btn pause" title="${c.paused ? "继续" : "暂停"}">${c.paused ? "▶" : "⏸"}</button>
        <button class="btn stop">⏹</button>
        <button class="btn shadow ${recording ? "rec" : ""}">${recording ? "⏹ 结束跟读" : "🎙 跟读评分"}</button>
        <span class="muted">${esc(c.status)}</span>
        <button class="btn x">✕</button>
      </div>`;
  }

  const placeholder = (label) => `<div class="ph"><span class="spin"></span> ${label}…</div>`;
  const isLoading = (c, name) => c.sec[name] === "loading";

  // 连音清单：去重；最多先显示 LINK_SHOWN 条（其余收在「显示全部」）；弱读集中成一行，超过 WEAK_SHOWN 个就收合
  const LINK_SHOWN = 6, WEAK_SHOWN = 4;
  function linkingItemsHtml(c) {
    const { main, weak } = FTUtil.organizeLinking(c.linking, { showWeak: c.showWeak });
    const row = ({ item: l, i }, n) => `<div class="lk" data-i="${i}">${NUM[n] || n + 1}
            <b>${esc(l.span)}</b> → <span class="ipa">/${esc(l.ipa)}/</span> <span class="tag">${esc(l.rule)}</span>
            <span class="muted">${esc(l.note)}</span> <span class="spk">🔊</span></div>`;
    const shown = main.slice(0, LINK_SHOWN).map(row).join("");
    const rest = main.length > LINK_SHOWN ? `<details class="senses more"><summary>显示全部（${main.length}）</summary>${main.slice(LINK_SHOWN).map((x, k) => row(x, k + LINK_SHOWN)).join("")}</details>` : "";
    const w = weak.map(({ item: l, i }) => `<span class="wk" data-i="${i}">${esc(l.span.toLowerCase())} <span class="ipa">/${esc(l.ipa)}/</span></span>`);
    const weakLine = !w.length ? "" : w.length <= WEAK_SHOWN ? `<div class="weak muted">弱读：${w.join(" · ")}</div>`
      : `<details class="senses weak"><summary>弱读：${w.slice(0, WEAK_SHOWN).join(" · ")} …（${w.length}）</summary>${w.slice(WEAK_SHOWN).join(" · ")}</details>`;
    return shown + rest + weakLine;
  }

  function linkingSectionHtml(c) {
    const tag = c.sec.link !== "done" || !c.linking.length ? "" : c.linking.some((l) => l.ai) ? '<span class="tag">规则＋AI</span>' : '<span class="tag local">本地规则</span>';
    const ipa = isLoading(c, "ipa") ? placeholder("音标")
      : c.ipa ? `<div class="ipa linked" style="margin-top:4px">连读：/${esc(c.ipa.linked)}/</div>` : ""; // 整段只显示连读音标（标准音标太多资讯）
    const items = isLoading(c, "link") ? placeholder("连音分析") : linkingItemsHtml(c);
    if (!isLoading(c, "ipa") && !isLoading(c, "link") && !c.ipa && !c.linking.length) return ""; // 非英文：没有连音
    const n = FTUtil.organizeLinking(c.linking, { showWeak: c.showWeak }).main.length;
    // 可收合（预设展开，记住使用者的选择）；收合时标题显示数量
    return `<details class="sec link"${c.linkOpen ? " open" : ""}><summary class="h" style="cursor:pointer">连音${c.linkOpen ? "" : `（${n}）▸`} ${tag}</summary>${ipa}${items}</details>`; // 不重复显示原文（网页上已有）
  }

  function wordHtml(w, i) {
    const others = (w.senses || []).filter((_, k) => k !== w.pick);
    return `<div class="w"><b>${esc(w.lemma || w.word)}</b>
        <span class="ipa">/${esc(w.ipa)}/</span><span class="spk" data-w="${i}">🔊</span>
        <span class="muted">${esc(w.pos)}</span> ${esc(w.meaning)}
        ${others.length ? `<details class="senses"><summary>其他义项（${others.length}）</summary>${others.map(esc).join("<br>")}</details>` : ""}
      </div>`;
  }

  function vocabSectionHtml(c) {
    // 预设展开（选项 vocabOpen）；收合时标题显示数量，选择会被记住
    if (isLoading(c, "vocab")) return c.vocabOpen ? `<div class="sec"><div class="h">生词</div>${placeholder("查词典、依语境挑选释义")}</div>` : "";
    if (!c.words.length) return "";
    return `<details class="sec vocab"${c.vocabOpen ? " open" : ""}><summary class="h" style="cursor:pointer">生词（${c.words.length}）${c.vocabOpen ? "" : "▸"}</summary>${c.words.map(wordHtml).join("")}</details>`;
  }

  // 除错模式：卡片上的追踪时间线（步骤、相对毫秒、错误）
  function timelineHtml(c) {
    const rows = c.timeline.map((e) => `<div${e.error ? ' class="bad"' : ""}>+${e.ms}ms ${esc(e.step)}${e.error ? " — " + esc(e.error.message) : e.reason ? " — " + esc(e.reason) : ""}</div>`).join("");
    return `<details class="senses tl"><summary>追踪 ${esc(c.traceId)}（${c.timeline.length} 步）</summary>${rows}</details>`;
  }

  function cardHtml(c) {
    return `
      ${toolbarHtml(c)}
      ${scoreHtml(c)}
      <div class="tr" style="margin-top:6px;min-height:1.6em">${isLoading(c, "tr") ? placeholder("翻译中") : esc(c.translation)}${c.translation && c.trEngine ? ` <span class="tag eng">${esc(c.trEngine)}</span>` : ""}</div>
      ${c.error ? `<div class="err">${esc(c.error)}</div>` : ""}
      ${c.error || c.timedOut ? `<button class="btn dbg-copy" style="margin-top:4px">複製除錯報告</button> <span class="muted dbg-msg"></span>` : ""}
      ${c.debug ? timelineHtml(c) : ""}
      ${c.offline ? `<div class="muted">⚡ 离线：部分区块改用本地词典与连音规则</div>` : ""}
      ${linkingSectionHtml(c)}
      ${vocabSectionHtml(c)}`;
  }

  const MIC_TIMEOUT_MS = 15000; // 蓝牙耳机切换到通话模式可能要好几秒
  function toggleShadowing(c) {
    if (c.rec === "recording") {
      port?.postMessage({ type: "rec-stop", text: c.text, ref: { ...(c.ipa || {}), linking: c.linking } });
      return;
    }
    if (c.rec === "starting" || c.rec === "scoring") return;
    c.score = null; c.rec = "starting"; render();
    port?.postMessage({ type: "rec-start" });
    setTimeout(() => {
      if (current !== c || c.rec !== "starting") return;
      c.rec = "error";
      c.recError = "麦克风没有回应：请到设定页按「授权麦克风」，并确认 macOS「系统设置 → 隐私与安全性 → 麦克风」已允许 Chrome。";
      render();
    }, MIC_TIMEOUT_MS);
  }

  // 连音 / 生词区块收合：记住使用者的选择（下次开卡片沿用）
  function bindSectionToggle(card, c, cls, key) {
    card.querySelector(`details.${cls}`)?.addEventListener("toggle", (e) => {
      if (c[key] === e.target.open) return;
      c[key] = e.target.open;
      chrome.storage.local.set({ [key]: c[key] }).catch((err) => console.warn(`[ft:content] save ${key} failed`, err));
      render();
    });
  }

  async function copyDebugReport(c, msgEl) {
    try {
      const card0 = { traceId: c.traceId, timeline: c.timeline, rx: c.rx, error: c.error, sections: c.sec, textLength: c.text.length, page: location.origin };
      const r = await chrome.runtime.sendMessage({ type: "ft-debug-report", card: card0 });
      await navigator.clipboard.writeText(JSON.stringify(r?.report || { error: r?.error || "背景程式没有回应", card: card0 }, null, 2));
      if (msgEl) msgEl.textContent = "已複製 ✓";
    } catch (e) { if (msgEl) msgEl.textContent = "複製失敗：" + e.message; }
  }

  function bindCardEvents(card, c) {
    const on = (sel, fn) => card.querySelectorAll(sel).forEach((el) => (el.onclick = (e) => fn(el, e)));
    on(".play", () => speak(c.text));
    on(".stop", () => { port?.postMessage({ type: "stop" }); if (c.paused) { c.paused = false; render(); } });
    bindSectionToggle(card, c, "link", "linkOpen");
    bindSectionToggle(card, c, "vocab", "vocabOpen");
    on(".pause", () => { c.paused = !c.paused; port?.postMessage({ type: c.paused ? "pause" : "resume" }); render(); });
    on(".x", close);
    on(".dbg-copy", () => copyDebugReport(c, card.querySelector(".dbg-msg")));
    on(".shadow", () => toggleShadowing(c));
    on(".myrec", () => port?.postMessage({ type: "rec-play" }));
    on(".ref", () => speak(c.text));
    on(".rate", (el) => { c.rate = +el.dataset.r; render(); speak(c.text); });
    on(".lk, .wk", (el, e) => { e.preventDefault(); speak(c.linking[+el.dataset.i].span); });
    on("[data-w]", (el) => { const w = c.words[+el.dataset.w]; speak(w.lemma || w.word, 0.85); });
    on("[data-say]", (el) => speak(el.dataset.say));
  }

  function render() {
    const c = current;
    const card = root.querySelector(".card");
    card.innerHTML = cardHtml(c);
    bindCardEvents(card, c);
    placeCard();
  }

  // 卡片位置：优先放在选取下方，放不下就放上方，再不行就贴齐视窗顶端并限制高度（内部卷动）；
  // 永远完整留在视窗内（上下左右各留 8px）。区块陆续到达卡片变高、视窗大小改变时重新计算
  const MARGIN = 8, GAP = 8;
  let anchor = null, cardResize = null;
  function placeCard() {
    if (EMBED) return;
    const card = root?.querySelector(".card");
    if (!card || card.hidden || !anchor) return;
    const vw = innerWidth, vh = innerHeight;
    card.style.maxHeight = vh - 2 * MARGIN + "px";
    card.style.bottom = "";
    const w = card.offsetWidth, h = card.offsetHeight;
    card.style.left = Math.max(MARGIN, Math.min(anchor.left, vw - w - MARGIN)) + "px";
    const below = anchor.bottom + GAP, above = anchor.top - GAP - h;
    let top;
    if (below + h <= vh - MARGIN) top = below;
    else if (above >= MARGIN) top = above;
    else top = Math.max(MARGIN, Math.min(below, vh - MARGIN - h)); // 两边都放不下：尽量靠近选取，但不超出视窗
    card.style.top = top + "px";
  }
  function position(rect) {
    const card = root.querySelector(".card");
    card.hidden = false;
    anchor = { left: rect.left, top: rect.top, bottom: rect.bottom };
    if (cardResize?.target !== card) { // 卡片元素可能随 host 重建而换新
      cardResize?.disconnect();
      cardResize = new ResizeObserver(placeCard); cardResize.observe(card); cardResize.target = card;
    }
    placeCard();
  }
  addEventListener("resize", placeCard, CAP);
  addEventListener("scroll", placeCard, CAP);

  const SECTIONS = ["tr", "ipa", "link", "vocab"];
  const SECTION_TIMEOUT_MS = 15000;

  // 区块完成：整块套用
  function applySection(me, name, data) {
    if (name === "tr") { me.translation = data.text; me.trEngine = data.engine || ""; }
    else if (name === "ipa") me.ipa = data;
    else if (name === "link") me.linking = data.items || [];
    else if (name === "vocab") me.words = data.words || [];
    me.sec[name] = "done";
  }

  // 区块失败：改用本地后备（离线词典 / 规则 / Chrome 内建翻译）
  function applyFallback(me, name) {
    const d = me.localData;
    if (name === "tr") {
      me.translation = me.localTranslation || ""; me.trEngine = me.translation ? CHROME_TAG : "";
      if (!me.builtinStarted) { me.builtinStarted = true; fetchLocalTranslation(me); } // 最后手段；点小圆点的手势还有效，需要时可直接下载模型
    }
    else if (name === "ipa") me.ipa = d?.ipa || null;
    else if (name === "link") me.linking = d?.linking || [];
    else if (name === "vocab") me.words = (d?.words || []).map((w) => ({ ...w, senses: [], pick: 0 }));
    me.sec[name] = "fallback";
  }

  function newCardState(text) {
    return { text, rate: 1, translation: "", ipa: null, linking: [], words: [], sec: Object.fromEntries(SECTIONS.map((n) => [n, "loading"])),
      status: "", error: "", offline: false, timedOut: false, rx: { received: 0, ignored: 0, errors: 0, why: "" }, showWeak: true, vocabOpen: true, linkOpen: true, paused: false, traceId: "", timeline: [], debug: false, rec: null, score: null, localData: null, localTranslation: "", builtinDone: false, trEngine: "", trError: "" };
  }

  const allSectionsDone = (me) => SECTIONS.every((n) => me.sec[n] !== "loading");

  const isRecBusy = (me) => me.rec === "recording" || me.rec === "starting" || me.rec === "scoring";

  // background → 卡片的讯息：每个区块完成时整块显示（不逐字）；失败的区块用本地结果
  function handlePortMessage(me, m, t0) {
    switch (m.type) {
      case "local": me.localData = m.data; return;
      case "section":
        if (m.failed) {
          applyFallback(me, m.name);
          // 翻译：本地 App 与 OpenAI 都不能用是正常情况（改用 Chrome 内建）；内建也没有结果才显示错误
          if (m.name === "tr" && m.noEngine) { me.trError = m.message; if (me.builtinDone && !me.translation) me.error = noEngineMsg(me); }
          else if (m.offline) me.offline = true; else if (!me.error) me.error = m.message;
        } else applySection(me, m.name, m.data);
        if (allSectionsDone(me)) me.status = `${Math.round(performance.now() - t0)} ms${m.cached ? "（缓存）" : ""}`;
        break;
      case "audio-ended":
        if (!me.paused) return;
        me.paused = false;
        break;
      case "speaking":
        me.status = m.engine === "system" ? (m.warn ? "云端语音失败，改用系统语音" : "系统语音") : `语音：${m.engine}`;
        if (m.warn && navigator.onLine) me.error = m.warn;
        break;
      case "rec":
        me.rec = m.state;
        me.recError = m.error === "MIC_DENIED"
          ? "尚未授权麦克风：请点扩展图标打开设定页，按「授权麦克风」后再试。"
          : m.error;
        break;
      case "score":
        me.rec = null; me.score = m.result;
        break;
      default:
        console.warn("[ft:content] unknown port message", m.type);
        return;
    }
    render();
  }

  // service worker 被回收或崩溃：别让卡片一直转圈
  function handlePortDisconnect(me) {
    port = null;
    if (!allSectionsDone(me)) {
      SECTIONS.filter((n) => me.sec[n] === "loading").forEach((n) => applyFallback(me, n));
      me.error = "与扩展背景程序的连线中断，请再试一次。";
    }
    if (isRecBusy(me)) { me.rec = "error"; me.recError = "连线中断，请再试一次。"; }
    render();
  }

  // 回传是否连线成功
  function connectPort(me, t0) {
    try { port = chrome.runtime.connect({ name: "ft" }); }
    catch (e) { // 扩展已重新载入：旧 content script 无法再连线
      console.warn("[ft:content] connect failed", e);
      SECTIONS.forEach((n) => (me.sec[n] = "fallback")); me.error = "FastTranslate 已更新，请重新整理此页后再试。";
      render();
      return false;
    }
    port.onDisconnect.addListener(() => { if (current === me) handlePortDisconnect(me); });
    port.onMessage.addListener((m) => {
      me.rx.received++;
      const label = `recv ${m?.type}${m?.name ? " " + m.name : ""}${m?.failed ? " (failed)" : ""}`;
      if (current !== me) { me.rx.ignored++; me.rx.why = "卡片已换新"; step(me, `${label} ignored`, { reason: me.rx.why }); return; }
      step(me, label);
      try { handlePortMessage(me, m, t0); }
      catch (e) { me.rx.errors++; me.rx.why = `${m?.type} ${m?.name || ""}: ${e.message}`; me.timeline.push(FTTrace.error("content", me.traceId, `${label} handler error`, e)); render(); }
    });
    step(me, "port connected");
    return true;
  }

  // Chrome 内建翻译：只当本地模型与 OpenAI 都失败时的后备，不先显示
  async function fetchLocalTranslation(me) {
    let out = null;
    try { out = await FTBi.translateBuiltin(me.text, FTLang.guess(me.text).replace(/^auto$/, "en")); }
    catch (e) { console.warn("[ft:content] built-in translate failed", e); }
    if (current !== me) return;
    me.builtinDone = true;
    me.localTranslation = out || "";
    if (me.sec.tr !== "fallback" || me.translation) return;
    // 背景引擎已经失败、而内建翻译比较晚才好：补上后备译文（没有结果就说明原因）
    if (out) { me.translation = out; me.trEngine = CHROME_TAG; me.status = ""; }
    else if (FTBi.builtinState() === "downloading") return; // 下载完成时由 onDownload 补上
    else if (!me.error) me.error = noEngineMsg(me);
    render();
  }

  // 卡片的追踪步骤：记录到 FTTrace，并放进卡片时间线（除错模式才显示）
  const step = (me, name, extra) => { me.timeline.push(T(me.traceId, name, extra)); if (me.timeline.length > 60) me.timeline.shift(); };

  // 保险：任何区块超过 SECTION_TIMEOUT_MS 还没回来，就改用本地后备并显示原因，绝不无限转圈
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

  // 诊断：问背景程式现在的状态（最多等 2 秒），直接显示在卡片上
  async function appendDiagnostics(me) {
    let d = null;
    try {
      const diag = chrome.runtime.sendMessage({ type: "ft-diag" }); // 扩展重新载入后会同步 throw
      d = await Promise.race([diag, new Promise((r) => setTimeout(() => r(null), 2000))]);
    } catch (e) {
      if (current === me) { me.error += ` 〔诊断失败：${e.message}〕`; render(); }
      return;
    }
    if (current !== me) return;
    me.error += diagnosisText(d, me);
    render();
  }

  function diagnosisText(d, me) {
    const rx = `卡片收到 ${me.rx.received}`;
    if (!d) return ` 〔诊断：背景程式没有回应，${rx}〕`;
    const last = d.lastEnrich ? `${d.lastEnrich.step}，${d.lastEnrich.agoSec}s 前` : "无（背景没收到请求）";
    const port = d.port ? `，背景送出 ${d.port.posted}／失败 ${d.port.failed}${d.port.lastError ? "（" + d.port.lastError + "）" : ""}${d.port.handlerError ? "，错误：" + d.port.handlerError : ""}` : "";
    const ignored = me.rx.ignored || me.rx.errors ? `（忽略 ${me.rx.ignored}、出错 ${me.rx.errors}：${me.rx.why}）` : "";
    return ` 〔诊断：背景 v${d.version}，已运行 ${d.upSec}s，词典${d.dict ? "已载入" : "未载入"}，进行中 ${d.inflight}，最后请求 ${last}${port}，${rx}${ignored}〕`;
  }

  // 卡片设定（除错模式、弱读、区块预设展开）：非同步载入后重画
  function loadCardOptions(me) {
    chrome.storage.local.get({ debugMode: false, showWeak: true, vocabOpen: true, linkOpen: true }).then((r) => {
      if (current !== me) return;
      me.debug = !!r.debugMode; me.showWeak = r.showWeak !== false; me.vocabOpen = r.vocabOpen !== false; me.linkOpen = r.linkOpen !== false; render();
    }).catch((e) => console.warn("[ft:content] load card options failed", e));
  }

  async function trigger(via = "") {
    const sel = getSelection();
    const text = normalizeSelection(sel?.toString());
    if (!text) return;
    const rect = sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : { left: 20, bottom: 20, top: 20 };
    startCard(text, rect, via);
  }

  // 打开卡片并开始分析（选取文字与弹出窗口共用）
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
    if (msg.type === "ft-trigger" && getSelection()?.toString().trim()) { prefetchText = null; hideDot(); trigger("alt-t"); }
  }
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  if (EMBED) window.FTPopup = { translate: (text) => { const t = normalizeSelection(text); if (t) startCard(t, { left: 0, top: 0, bottom: 0 }, "popup"); } };
})();
