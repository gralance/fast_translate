(() => {
  if (self.FTCardView) return;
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

  function scoreHtml(c) {
    if (c.rec === "recording")
      return `<div class="score"><span class="spin" style="border-color:#cf222e;border-right-color:transparent"></span> 录音中… 念完后按「⏹ 结束跟读」</div>`;
    if (c.rec === "starting") return `<div class="score"><span class="spin"></span> 正在启动麦克风…</div>`;
    if (c.rec === "scoring") return `<div class="score"><span class="spin"></span> 正在评分…</div>`;
    if (c.rec === "error")
      return `<div class="score err">${esc(c.recError)}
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
      ${(r.words || [])
        .map(
          (
            w,
          ) => `<div class="w"><b class="bad">${esc(w.word)}</b> <span class="spk" data-say="${esc(w.word)}">🔊</span>
          正确 <span class="ipa">${esc(w.expected)}</span> · 你的 <span class="ipa bad">${esc(w.heard)}</span>
          <div>${esc(w.tip)}</div></div>`,
        )
        .join("")}
      ${(r.linking || [])
        .filter((l) => !l.done)
        .map(
          (l) =>
            `<div class="w">连音 <b>${esc(l.span)}</b> <span class="spk" data-say="${esc(l.span)}">🔊</span> <span class="muted">${esc(l.tip)}</span></div>`,
        )
        .join("")}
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

  const LINK_SHOWN = 6,
    WEAK_SHOWN = 4;
  function linkingItemsHtml(c) {
    const { main, weak } = FTUtil.organizeLinking(c.linking, { showWeak: c.showWeak });
    const row = ({ item: l, i }, n) => `<div class="lk" data-i="${i}">${NUM[n] || n + 1}
            <b>${esc(l.span)}</b> → <span class="ipa">/${esc(l.ipa)}/</span> <span class="tag">${esc(l.rule)}</span>
            <span class="muted">${esc(l.note)}</span> <span class="spk">🔊</span></div>`;
    const shown = main.slice(0, LINK_SHOWN).map(row).join("");
    const rest =
      main.length > LINK_SHOWN
        ? `<details class="senses more"><summary>显示全部（${main.length}）</summary>${main
            .slice(LINK_SHOWN)
            .map((x, k) => row(x, k + LINK_SHOWN))
            .join("")}</details>`
        : "";
    const w = weak.map(
      ({ item: l, i }) =>
        `<span class="wk" data-i="${i}">${esc(l.span.toLowerCase())} <span class="ipa">/${esc(l.ipa)}/</span></span>`,
    );
    const weakLine = !w.length
      ? ""
      : w.length <= WEAK_SHOWN
        ? `<div class="weak muted">弱读：${w.join(" · ")}</div>`
        : `<details class="senses weak"><summary>弱读：${w.slice(0, WEAK_SHOWN).join(" · ")} …（${w.length}）</summary>${w.slice(WEAK_SHOWN).join(" · ")}</details>`;
    return shown + rest + weakLine;
  }

  function linkingSectionHtml(c) {
    const tag =
      c.sec.link !== "done" || !c.linking.length
        ? ""
        : c.linking.some((l) => l.ai)
          ? '<span class="tag">规则＋AI</span>'
          : '<span class="tag local">本地规则</span>';
    const ipa = isLoading(c, "ipa")
      ? placeholder("音标")
      : c.ipa
        ? `<div class="ipa linked" style="margin-top:4px">连读：/${esc(c.ipa.linked)}/</div>`
        : "";
    const items = isLoading(c, "link") ? placeholder("连音分析") : linkingItemsHtml(c);
    if (!isLoading(c, "ipa") && !isLoading(c, "link") && !c.ipa && !c.linking.length) return "";
    const n = FTUtil.organizeLinking(c.linking, { showWeak: c.showWeak }).main.length;
    return `<details class="sec link"${c.linkOpen ? " open" : ""}><summary class="h" style="cursor:pointer">连音${c.linkOpen ? "" : `（${n}）▸`} ${tag}</summary>${ipa}${items}</details>`;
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
    if (isLoading(c, "vocab"))
      return c.vocabOpen
        ? `<div class="sec"><div class="h">生词</div>${placeholder("查词典、依语境挑选释义")}</div>`
        : "";
    if (!c.words.length) return "";
    return `<details class="sec vocab"${c.vocabOpen ? " open" : ""}><summary class="h" style="cursor:pointer">生词（${c.words.length}）${c.vocabOpen ? "" : "▸"}</summary>${c.words.map(wordHtml).join("")}</details>`;
  }

  function timelineHtml(c) {
    const rows = c.timeline
      .map(
        (e) =>
          `<div${e.error ? ' class="bad"' : ""}>+${e.ms}ms ${esc(e.step)}${e.error ? " — " + esc(e.error.message) : e.reason ? " — " + esc(e.reason) : ""}</div>`,
      )
      .join("");
    return `<details class="senses tl"><summary>追踪 ${esc(c.traceId)}（${c.timeline.length} 步）</summary>${rows}</details>`;
  }

  /**
   * Card inner HTML for a card state; all user text is escaped.
   * @param {object} c card state
   * @returns {string}
   */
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

  self.FTCardView = { CSS, cardHtml };
})();
