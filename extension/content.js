// FastTranslate content script：取得选取文字、本地即时翻译、显示卡片（Shadow DOM）、跟读评分
(() => {
  if (window.__fastTranslate) return;
  window.__fastTranslate = true;

  // ---------- 本地翻译（Chrome Translator API，固定 en → zh-Hant，离线可用） ----------
  let translatorP = null;
  function getTranslator() {
    if (translatorP) return translatorP;
    translatorP = (async () => {
      if (!("Translator" in self)) return null;
      const opts = { sourceLanguage: "en", targetLanguage: "zh-Hant" };
      const avail = await Translator.availability(opts);
      if (avail === "unavailable") return null;
      if (avail !== "available" && !navigator.userActivation?.isActive) return null;
      return Translator.create(opts);
    })().catch(() => null);
    translatorP.then((t) => { if (!t) translatorP = null; });
    return translatorP;
  }
  getTranslator();

  // 选取文字时预热（启动本地词典）
  let warmed = 0;
  document.addEventListener("mouseup", () => {
    if (Date.now() - warmed < 20000 || !getSelection()?.toString().trim()) return;
    warmed = Date.now();
    // 没有人回覆会 reject；扩展重新载入后 chrome.runtime 也会直接 throw
    try { chrome.runtime.sendMessage({ type: "ft-warm" }).catch(() => {}); } catch {}
  }, true);

  // ---------- UI ----------
  let host, root, port, current;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const NUM = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮";

  const CSS = `
  :host{all:initial}
  .card{position:fixed;z-index:2147483647;width:460px;max-height:72vh;overflow:auto;background:#fff;color:#1f2328;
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
  .src u{text-decoration:underline 2px #0969da;text-underline-offset:3px;cursor:pointer}
  .lk{margin:3px 0;cursor:pointer} .lk:hover{background:rgba(9,105,218,.08);border-radius:4px}
  .tag{display:inline-block;font-size:11px;padding:0 6px;border-radius:9px;background:#ddf4ff;color:#0550ae;margin-right:4px}
  .tag.local{background:#eee;color:#666}
  .w{margin:6px 0} .w b{font-size:15px} .spk{cursor:pointer;margin-left:4px}
  .err{color:#cf222e;font-size:13px}
  .src .wd{cursor:pointer;border-radius:3px}.src .wd:hover{background:rgba(9,105,218,.15)}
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
    root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${CSS}</style><div class="card" hidden></div><div class="dot" hidden title="FastTranslate"></div>`;
    document.documentElement.appendChild(host);
    root.querySelector(".card").addEventListener("mousedown", (e) => e.stopPropagation());
    const dot = root.querySelector(".dot");
    dot.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); }); // 保留选取
    dot.addEventListener("click", () => { dot.hidden = true; trigger(); });
  }

  // ---------- 选取后出现小圆点，点一下打开卡片 ----------
  const hideDot = () => { if (root) root.querySelector(".dot").hidden = true; };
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
    }, 10);
  }, true);
  document.addEventListener("mousedown", (e) => { if (!host || !e.composedPath().includes(host)) hideDot(); }, true);
  document.addEventListener("keydown", hideDot, true);
  addEventListener("scroll", hideDot, true);

  function close() {
    if (!current) return;
    if (current.rec === "recording") port?.postMessage({ type: "rec-stop-silent" });
    port?.postMessage({ type: "stop" });
    port?.disconnect();
    port = null;
    current = null;
    root.querySelector(".card").hidden = true;
  }
  document.addEventListener("mousedown", (e) => { if (current && !e.composedPath().includes(host)) close(); }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); }, true);

  const speak = (text, rate) => port?.postMessage({ type: "speak", text, rate: rate ?? current.rate });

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

  function render() {
    const c = current;
    const card = root.querySelector(".card");
    let srcHtml = esc(c.text);
    for (const l of c.linking) {
      const e = esc(l.span);
      if (e && e.includes(" ") && srcHtml.includes(e) && !srcHtml.includes(`>${e}</u>`))
        srcHtml = srcHtml.replace(e, () => `<u>${e}</u>`); // 函数形式：避免 $& 等特殊替换符
    }
    card.innerHTML = `
      <div class="bar">
        <button class="btn play">🔊 朗读</button>
        <button class="btn rate ${c.rate === 0.75 ? "on" : ""}" data-r="0.75">0.75x</button>
        <button class="btn rate ${c.rate === 1 ? "on" : ""}" data-r="1">1x</button>
        <button class="btn stop">⏹</button>
        <button class="btn shadow ${c.rec === "recording" ? "rec" : ""}">${c.rec === "recording" ? "⏹ 结束跟读" : "🎙 跟读评分"}</button>
        <span class="muted">${esc(c.status)}</span>
        <button class="btn x">✕</button>
      </div>
      ${scoreHtml(c)}
      <div class="tr" style="margin-top:6px">${esc(c.translation) || '<span class="muted">翻译中…</span>'}</div>
      ${c.error ? `<div class="err">${esc(c.error)}</div>` : ""}
      ${c.offline ? `<div class="muted">⚡ 离线模式：显示本地词典与连音规则的结果</div>` : ""}
      <div class="sec"><div class="h">原文 · 连音 ${c.linkLocal ? '<span class="tag local">本地规则</span>' : c.linking.length ? '<span class="tag">AI 校正</span>' : ""}</div>
        <div class="src">${srcHtml}</div>
        ${c.ipa ? `<div class="ipa muted" style="margin-top:4px">标准：/${esc(c.ipa.standard)}/</div>
                   <div class="ipa">连读：/${esc(c.ipa.linked)}/</div>` : ""}
        ${c.linking.map((l, i) => `<div class="lk" data-i="${i}">${NUM[i] || i + 1}
            <b>${esc(l.span)}</b> → <span class="ipa">/${esc(l.ipa)}/</span> <span class="tag">${esc(l.rule)}</span>
            <span class="muted">${esc(l.note)}</span> <span class="spk">🔊</span></div>`).join("")}
      </div>
      ${c.words.length || c.phrases.length ? `<div class="sec"><div class="h">生词</div>
        ${c.words.map((w, i) => `<div class="w"><b>${esc(w.lemma || w.word)}</b>
            <span class="ipa">/${esc(w.ipa)}/</span><span class="spk" data-w="${i}">🔊</span>
            <span class="muted">${esc(w.pos)}</span> ${esc(w.meaning)}
            ${w.context ? `<div class="muted">语境：${esc(w.context)}</div>` : ""}
            ${w.example ? `<div>例：${esc(w.example)} <span class="spk" data-say="${esc(w.example)}">🔊</span></div><div class="muted">${esc(w.example_zh)}</div>` : ""}
            </div>`).join("")}
        ${c.phrases.map((p) => `<div class="w"><b>${esc(p.text)}</b> <span class="spk" data-say="${esc(p.text)}">🔊</span> ${esc(p.meaning)}</div>`).join("")}
      </div>` : ""}
      ${c.loading ? `<div class="muted" style="margin-top:6px"><span class="spin"></span> AI 分析中（翻译、音标、连音、生词）…</div>` : ""}`;

    card.querySelector(".play").onclick = () => speak(c.text);
    card.querySelector(".stop").onclick = () => port?.postMessage({ type: "stop" });
    card.querySelector(".x").onclick = close;
    card.querySelector(".shadow").onclick = () => {
      if (c.rec === "recording") port?.postMessage({ type: "rec-stop", text: c.text, ref: { ...(c.ipa || {}), linking: c.linking } });
      else if (c.rec !== "starting" && c.rec !== "scoring") {
        c.score = null; c.rec = "starting"; render();
        port?.postMessage({ type: "rec-start" });
        setTimeout(() => { if (current === c && c.rec === "starting") {
          c.rec = "error"; c.recError = "麦克风没有回应：请到设定页按「授权麦克风」，并确认 macOS「系统设置 → 隐私与安全性 → 麦克风」已允许 Chrome。"; render(); } }, 15000); // 蓝牙耳机切换到通话模式可能要好几秒
      }
    };
    card.querySelector(".myrec")?.addEventListener("click", () => port?.postMessage({ type: "rec-play" }));
    card.querySelector(".ref")?.addEventListener("click", () => speak(c.text));
    card.querySelectorAll(".rate").forEach((b) => (b.onclick = () => { c.rate = +b.dataset.r; render(); speak(c.text); }));
    card.querySelectorAll(".lk").forEach((el) => (el.onclick = () => speak(c.linking[+el.dataset.i].span)));
    // 原文每个单词都可单独点读
    const walker = document.createTreeWalker(card.querySelector(".src"), NodeFilter.SHOW_TEXT);
    const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      const frag = document.createDocumentFragment();
      for (const part of n.textContent.split(/([A-Za-z]+(?:['’][A-Za-z]+)*)/)) {
        if (/^[A-Za-z]/.test(part)) { const sp = document.createElement("span"); sp.className = "wd"; sp.textContent = part; frag.append(sp); }
        else if (part) frag.append(part);
      }
      n.replaceWith(frag);
    }
    card.querySelectorAll(".src .wd").forEach((el) => (el.onclick = (e) => { e.stopPropagation(); speak(el.textContent, 0.85); }));
    card.querySelectorAll(".src u").forEach((el) => (el.onclick = () => speak(el.textContent)));
    card.querySelectorAll("[data-w]").forEach((el) => (el.onclick = () => { const w = c.words[+el.dataset.w]; speak(w.lemma || w.word, 0.85); }));
    card.querySelectorAll("[data-say]").forEach((el) => (el.onclick = () => speak(el.dataset.say)));
  }

  function position(rect) {
    const card = root.querySelector(".card");
    card.hidden = false;
    const W = 460, vw = innerWidth, vh = innerHeight;
    const left = Math.min(Math.max(8, rect.left), vw - W - 8);
    if (rect.bottom + 8 > vh * 0.55 && rect.top > vh * 0.45) { card.style.top = ""; card.style.bottom = vh - rect.top + 8 + "px"; }
    else { card.style.bottom = ""; card.style.top = rect.bottom + 8 + "px"; }
    card.style.left = left + "px";
  }

  // 合并 AI 结果与本地结果
  function mergeWord(c, ev) {
    const i = c.words.findIndex((w) => (w.lemma || w.word).toLowerCase() === (ev.lemma || ev.word).toLowerCase());
    if (i >= 0) c.words[i] = { ...c.words[i], ...ev, local: false };
    else c.words.push(ev);
  }

  function applyLocal(me) {
    const d = me.localData; if (!d) return;
    if (!me.ipa) me.ipa = d.ipa;
    if (!me.linking.length) { me.linking = d.linking; me.linkLocal = true; }
    for (const w of d.words) if (!me.words.some((x) => x.lemma === w.lemma)) me.words.push(w);
    if (!me.translation && me.localTranslation) me.translation = me.localTranslation;
  }
  function applyAI(me) {
    for (const ev of me.pending) {
      if (ev.type === "translation") { me.translation = ev.text; me.llmTranslated = true; }
      else if (ev.type === "ipa") me.ipa = ev;
      else if (ev.type === "linking") me.linking.push(ev);
      else if (ev.type === "word") mergeWord(me, ev);
      else if (ev.type === "phrase") me.phrases.push(ev);
    }
    me.pending = [];
    if (!me.translation && me.localTranslation) me.translation = me.localTranslation;
  }

  async function trigger() {
    const sel = getSelection();
    const text = sel?.toString().replace(/\s+/g, " ").trim();
    if (!text) return;
    const t0 = performance.now();
    ensureHost();
    close();
    const rect = sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : { left: 20, bottom: 20, top: 20 };
    current = { text, rate: 1, translation: "", ipa: null, linking: [], linkLocal: false, words: [], phrases: [],
      loading: true, status: "", error: "", rec: null, score: null, pending: [], localData: null, localTranslation: "" };
    const me = current;
    position(rect);
    render();

    try { port = chrome.runtime.connect({ name: "ft" }); }
    catch (e) { // 扩展已重新载入：旧 content script 无法再连线
      me.loading = false; me.error = "FastTranslate 已更新，请重新整理此页后再试。";
      render();
      return;
    }
    port.onDisconnect.addListener(() => {
      // service worker 被回收或崩溃：别让卡片一直转圈
      if (current !== me) return;
      port = null;
      if (me.loading) { applyLocal(me); me.loading = false; me.error = "与扩展背景程序的连线中断，请再试一次。"; }
      if (me.rec === "recording" || me.rec === "starting" || me.rec === "scoring") { me.rec = "error"; me.recError = "连线中断，请再试一次。"; }
      render();
    });
    port.onMessage.addListener((m) => {
      if (current !== me) return;
      // 不逐步显示：本地结果与 AI 事件都先暂存，AI 全部完成后一次显示；AI 失败或离线才用本地结果
      if (m.type === "local") { me.localData = m.data; return; }
      if (m.type === "event") { me.pending.push(m.ev); return; }
      if (m.type === "done") {
        applyAI(me);
        me.loading = false;
        me.status = `${Math.round(performance.now() - t0)} ms${m.cached ? "（缓存）" : ""}`;
      } else if (m.type === "offline" || m.type === "error") {
        if (me.pending.length) applyAI(me); // 已收到的部分仍可用
        applyLocal(me);
        me.loading = false;
        if (m.type === "offline") me.offline = true; else me.error = m.message;
      } else if (m.type === "speaking") {
        me.status = m.engine === "system" ? (m.warn ? "云端语音失败，改用系统语音" : "系统语音") : `语音：${m.engine}`;
        if (m.warn && navigator.onLine) me.error = m.warn;
      } else if (m.type === "rec") {
        me.rec = m.state;
        me.recError = m.error === "MIC_DENIED"
          ? "尚未授权麦克风：请点扩展图标打开设定页，按「授权麦克风」后再试。"
          : m.error;
      } else if (m.type === "score") {
        me.rec = null; me.score = m.result;
      }
      render();
    });
    port?.postMessage({ type: "enrich", text });

    try {
      const tr = await getTranslator();
      if (tr && current === me && !me.llmTranslated) {
        const out = await tr.translate(text);
        if (current === me) me.localTranslation = out; // 只当后备，不先显示
      }
    } catch {}
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "ft-trigger" && getSelection()?.toString().trim()) { hideDot(); trigger(); }
  });
})();
