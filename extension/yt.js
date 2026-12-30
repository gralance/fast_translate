// FastTranslate YouTube 双语字幕（进阶版）
// 取得播放器下载的整份字幕（任何语言）→ lib/segment.js 合并成完整句子 → 先整份翻译 → 播放时同步显示「英文整句 + 繁中」
(() => {
  if (window.__ftYt) return;
  window.__ftYt = true;

  let enabled = true;
  let fontAdj = -8;
  chrome.storage.local.get({ ytBi: true, ytFontAdj: "-8" }, (s) => { enabled = s.ytBi; fontAdj = +s.ytFontAdj || 0; paintBtn(); });
  chrome.storage.onChanged.addListener((c) => { if (c.ytFontAdj) fontAdj = +c.ytFontAdj.newValue || 0; });

  const st = { vid: null, key: null, sents: [], zh: [], lang: "" };
  const vidNow = () => new URL(location.href).searchParams.get("v") || (location.pathname.match(/\/shorts\/([\w-]+)/) || [])[1] || null;

  // ---------- 解析字幕（json3 / XML → 事件；断句交给 lib/segment.js 的纯函数） ----------
  function eventsXml(xml) {
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const toks = [];
    for (const p of doc.querySelectorAll("p, text")) {
      const isSrv1 = p.tagName === "text";
      const t0 = isSrv1 ? +p.getAttribute("start") * 1000 : +p.getAttribute("t");
      const d = isSrv1 ? +p.getAttribute("dur") * 1000 : +p.getAttribute("d");
      const ss = p.querySelectorAll("s");
      if (ss.length) for (const s of ss) { const tx = s.textContent.trim(); if (tx) toks.push({ startMs: t0 + +(s.getAttribute("t") || 0), endMs: t0 + d, text: tx }); }
      else { const tx = p.textContent.replace(/\s+/g, " ").trim(); if (tx) toks.push({ startMs: t0, endMs: t0 + d, text: tx, line: true }); }
    }
    return toks;
  }
  const parseEvents = (body) => (body.trim().startsWith("{") ? FTSegment.eventsFromJson3(JSON.parse(body)) : eventsXml(body));
  const isChineseTrack = (lang) => /^(zh|yue)/i.test(lang);

  // ---------- 接收字幕档 ----------
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data?.__ftTimedtext) return;
    const { url, body } = e.data.__ftTimedtext;
    let u; try { u = new URL(url, location.origin); } catch { return; }
    const v = u.searchParams.get("v"), lang = u.searchParams.get("lang") || "", tlang = u.searchParams.get("tlang");
    if (v && v !== vidNow()) return;
    const key = `${v}|${lang}|${u.searchParams.get("kind") || ""}|${tlang || ""}`;
    if (key === st.key) return;
    // YouTube 自动翻译的轨（tlang）不再翻一次；其余语言都断句 + 翻成繁中（中文轨只转台湾用语）
    if (tlang || !lang) { reset(v); st.key = key; return; }
    const traceId = FTTrace.newId("yt");
    let sents;
    try { sents = FTSegment.segmentCaptions(parseEvents(body), lang); }
    catch (err) { // 任何错误：不接管，播放器照常显示原生字幕
      FTTrace.error("yt", traceId, "caption segmentation failed, showing native captions", err);
      reset(v); st.key = key; return;
    }
    if (!sents.length) return;
    reset(v);
    st.key = key; st.lang = lang;
    st.sents = sents;
    st.zh = new Array(sents.length).fill(null);
    FTTrace.step("yt", traceId, "captions segmented", { lang, sentences: sents.length });
    translateAll(key);
  });
  window.postMessage({ __ftTTReplay: true }, location.origin);

  async function translateAll(key) {
    const v = video();
    const t = (v?.currentTime || 0) * 1000;
    const order = st.sents.map((s, i) => i).sort((a, b) => {
      const da = st.sents[a].startMs >= t - 5000 ? st.sents[a].startMs - t : 1e12 + t - st.sents[a].startMs;
      const db = st.sents[b].startMs >= t - 5000 ? st.sents[b].startMs - t : 1e12 + t - st.sents[b].startMs;
      return da - db;
    });
    const title = document.title.replace(/ - YouTube$/, "");
    for (let i = 0; i < order.length; i += 10) {
      if (st.key !== key) return;
      const ids = order.slice(i, i + 10).sort((a, b) => a - b);
      try {
        const texts = ids.map((j) => st.sents[j].text);
        const out = isChineseTrack(st.lang) ? await toTaiwanOnly(texts) : await FTBi.translate(texts, { context: `YouTube 影片字幕，标题：${title}` });
        if (st.key !== key) return;
        ids.forEach((j, k) => (st.zh[j] = out[k] || ""));
      } catch (e) { console.warn("[ft:yt] 字幕翻译失败", e); showError(e.message); return; }
    }
  }

  // 中文字幕轨：不翻译，只转台湾用语（转换在 background；设定关闭时原样回传）
  async function toTaiwanOnly(texts) {
    const r = await chrome.runtime.sendMessage({ type: "zh-tw", texts });
    if (!r?.ok) throw new Error(r?.error || "繁体转换失败");
    return r.out;
  }

  function reset(v) {
    st.vid = v; st.key = null; st.sents = []; st.zh = []; st.last = -2;
    errMsg = ""; // 上一部影片的错误不要带到新影片
    if (box) box.hidden = true;
    document.documentElement.classList.remove("ft-yt-on");
  }

  // ---------- 显示 ----------
  const css = document.createElement("style");
  css.textContent = `
  html.ft-yt-on .ytp-caption-window-container{display:none!important}
  .ft-yt{position:absolute;left:50%;transform:translateX(-50%);z-index:40;width:max-content;max-width:86%;text-align:center;pointer-events:none;
    font-family:"YouTube Noto",Roboto,-apple-system,"PingFang TC","Noto Sans TC",sans-serif;transition:bottom .15s}
  .ft-yt span{background:rgba(8,8,8,.75);color:#fff;padding:.08em .35em;line-height:1.45;box-decoration-break:clone;-webkit-box-decoration-break:clone}
  .ft-yt .zh span{color:#ffe28a}
  .ft-yt .err span{color:#ff9b9b;font-size:.7em}
  .ft-yt-btn{font:700 15px/1 -apple-system,"PingFang TC",sans-serif!important;color:#fff;opacity:.9;vertical-align:top;text-align:center}
  .ft-yt-btn.off{opacity:.45;text-decoration:line-through}`;
  document.documentElement.append(css);

  let box = null, errMsg = "";
  const video = () => document.querySelector("#movie_player video, video.html5-main-video");
  const player = () => document.querySelector("#movie_player");
  const ccOn = () => document.querySelector(".ytp-subtitles-button")?.getAttribute("aria-pressed") === "true";
  function showError(m) { errMsg = m; st.last = -2; }

  function ensureBox(p) {
    if (box?.isConnected && box.parentElement === p) return box;
    box = document.createElement("div");
    box.className = "ft-yt";
    for (const c of ["en", "zh", "err"]) { const d = document.createElement("div"); d.className = c; d.append(document.createElement("span")); box.append(d); }
    p.append(box);
    return box;
  }

  function find(t) {
    const a = st.sents; let lo = 0, hi = a.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m].startMs <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans >= 0 && t < a[ans].endMs ? ans : -1;
  }

  // 每 120 ms：换影片就重置；字幕开着时更新位置、大小与目前句子
  function tick() {
    const p = player(), v = video();
    if (st.vid && st.vid !== vidNow()) reset(vidNow());
    const active = enabled && p && v && st.sents.length && ccOn();
    document.documentElement.classList.toggle("ft-yt-on", !!active);
    if (!active) { if (box) box.hidden = true; return; }
    const b = ensureBox(p);
    b.hidden = false;
    layoutBox(b, p);
    paintSentence(b, find(v.currentTime * 1000));
  }

  // 控制列出现时往上移；字体随播放器高度（14–34 px）再加上使用者微调，最小 8 px
  function layoutBox(b, p) {
    const h = p.clientHeight;
    const controls = !p.classList.contains("ytp-autohide");
    b.style.bottom = (controls ? Math.max(60, h * 0.1) : h * 0.05) + "px";
    b.style.fontSize = Math.max(8, Math.max(14, Math.min(34, h * 0.042)) + fontAdj) + "px";
  }

  // 显示第 i 句（-1＝没有）：内容没变就不动 DOM
  function paintSentence(b, i) {
    const key = i + "|" + (i >= 0 ? st.zh[i] : "") + "|" + errMsg;
    if (key === st.last) return;
    st.last = key;
    const [en, zh, er] = b.querySelectorAll("span");
    en.textContent = i >= 0 && !isChineseTrack(st.lang) ? st.sents[i].text : ""; // 中文轨只显示一行（转换后的繁中）
    zh.textContent = i >= 0 ? (st.zh[i] ?? "…") : "";
    er.textContent = errMsg;
    en.parentElement.hidden = !en.textContent;
    zh.parentElement.hidden = !zh.textContent;
    er.parentElement.hidden = !errMsg;
  }
  setInterval(tick, 120);

  // ---------- 播放器上的开关按钮 ----------
  let btn = null;
  function paintBtn() {
    if (!btn) return;
    btn.classList.toggle("off", !enabled);
    btn.title = enabled ? "FastTranslate 双语字幕：开（需先打开英文 CC 字幕）" : "FastTranslate 双语字幕：关";
  }
  setInterval(() => {
    const rc = document.querySelector(".ytp-right-controls");
    if (!rc || rc.querySelector(".ft-yt-btn")) return;
    btn = document.createElement("button");
    btn.className = "ytp-button ft-yt-btn";
    btn.textContent = "双";
    btn.onclick = () => { enabled = !enabled; chrome.storage.local.set({ ytBi: enabled }); paintBtn(); st.last = -2; };
    rc.prepend(btn);
    paintBtn();
  }, 1000);
})();
