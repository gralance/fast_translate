// @ts-check
// FTSegment：YouTube 字幕 → 适合翻译的整句（纯函数，不碰 DOM / chrome.*，可在 Node 测试）
//
// 输入是播放器下载的字幕事件（人工字幕一行一个事件；自动字幕 ASR 一个字/词一个 token），输出 [{text, startMs, endMs}]。
// 两种策略：
//  - 以空白分词的语言（英、西、法…）：沿用 0.7 版的规则（句末标点、长停顿、字数上限），行为不变（有 golden test 保护）
//  - 不以空白分词或 ASR 没标点的语言（日、中、韩、泰…）：
//      (a) 停顿 ≥ PAUSE_MS 先切成「话段」（ASR 字幕没有标点，停顿是最可靠的句界）；韩语句末语尾（요/다/니다/까…）+ 短停顿也切
//      (b) 每个话段用 Intl.Segmenter（sentence）依标点切句（人工字幕有 。！？）
//      (c) 超过上限（无标点约 3 秒、有标点 5 秒，或 40 字）再从最好的位置（逗号、最长停顿、靠近中间）切开；太短的碎片并回相邻句
//    接缝：两边是汉字 / 假名 / 泰文等不用空白的文字就直接相连；韩文、拉丁字母之间保留空白
(function (g) {
  if (g.FTSegment) return;

  /** @typedef {{ text: string, startMs: number, endMs: number, line?: boolean }} CaptionEvent  line=true：人工字幕整行 */
  /** @typedef {{ text: string, startMs: number, endMs: number }} Segment */

  const PAUSE_MS = 700;       // 停顿超过这个就断句
  const KO_PAUSE_MS = 300;    // 韩语句末语尾后面只要有这么长的停顿就断句
  const MAX_MS = 3000;        // 一句最长时间（超过就再切）：没有标点的字幕（ASR）
  const MAX_MS_PUNCT = 5000;  // 有句末标点的字幕：句界靠标点，上限放宽（bench/SEGMENT_EVAL.md：3 秒会把一般长度的句子切成两半）
  const MAX_CHARS = 40;       // 一句最多字数（不含空白）
  const MIN_CHARS = 4;        // 比这短的碎片并回相邻句
  const LINGER_MS = 1500;     // 句子显示到下一句开始，最多多留这么久
  const CHAR_MS = 110;        // 估计不出语速时，每个字的发音长度（用来从 token 开始时间推算停顿）

  const NO_SPACE_LANG = /^(zh|yue|ja|ko|th|lo|km|my)/i; // 走新策略的语言（韩语有空白但 ASR 一样没标点）
  const NO_SPACE_CHAR = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]/;
  const NOISE = /^[[(（［【♪].*[\])）］】♪]$|^♪+$/; // [Music]、［音楽］、♪…
  const SENT_END = /[。！？!?…．.]["'」』）)\]]*$/;
  const SOFT_BREAK = /[、，,；;：:]/;
  const KO_FINAL = /(요|다|니다|까|죠|네|군요|세요|줘|야|지|자|어|아)$/; // 존댓말 + 반말 종결어미
  const JA_PARTICLE_END = /[はがをにでともへやてね]$/; // 日文文节结尾的助词：后面接的不是平假名时是不错的切点
  const HIRAGANA = /^[\u3040-\u309f]/;

  const countChars = (s) => s.replace(/\s+/g, "").length;

  // ---------- 0.7 版的英文（以空白分词语言）规则，行为维持不变 ----------
  /** @param {CaptionEvent[]} toks @returns {Segment[]} */
  function segmentSpaced(toks) {
    /** @type {Segment[]} */
    const out = [];
    /** @type {CaptionEvent[]} */
    let cur = [];
    const words = () => cur.reduce((n, k) => n + k.text.split(" ").length, 0);
    const push = (end) => {
      if (!cur.length) return;
      const text = cur.map((k) => k.text).join(" ").replace(/\s+/g, " ").replace(/\s+([,.?!;:])/g, "$1").trim();
      if (text && !/^\[.*\]$/.test(text)) out.push({ text, startMs: cur[0].startMs, endMs: end });
      cur = [];
    };
    for (let i = 0; i < toks.length; i++) {
      const k = toks[i], nx = toks[i + 1];
      cur.push(k);
      // 人工字幕整行：停顿 = 下一行开始 − 这行结束；ASR 逐字：用字与字的开始时间差
      const gap = nx ? (k.line ? nx.startMs - k.endMs : nx.startMs - k.startMs) : Infinity;
      const n = words();
      const endP = /[.?!…]["')\]]?$/.test(k.text);
      if (!nx || (endP && n >= 3) || gap > 1800 || (n >= 18 && (/[,;:]$/.test(k.text) || gap > 700)) || (n >= 12 && !k.line && gap > 900) || n >= 28)
        push(nx ? Math.min(nx.startMs, Math.max(k.endMs, k.startMs + 400)) : k.endMs);
    }
    return out;
  }

  // ---------- 日 / 中 / 韩 / 泰 ----------
  /** 字串里每个字元对应的时间：token 内依字数线性内插 */
  /** @typedef {{ text: string, times: number[], endMs: number }} Run  times[i] = 第 i 个字元开始的时间 */

  /** token 之间要不要空白：任一边是不用空白的文字就直接相连 */
  const seam = (a, b) => (!a || !b || NO_SPACE_CHAR.test(a.slice(-1)) || NO_SPACE_CHAR.test(b[0]) ? "" : " ");

  /** token → Run（附每个字元时间）；token 的发音长度 = 到下一个 token 开始（但不超过事件结束） */
  function toRun(toks, nextStartMs = Infinity) {
    let text = "";
    /** @type {number[]} */
    const times = [];
    const tokenStarts = new Set(); // token 边界（ASR 切在这里不会切断单字）
    toks.forEach((k, i) => {
      const sep = seam(text, k.text);
      if (sep) times.push(k.startMs);
      if (i) tokenStarts.add(text.length + sep.length);
      const nx = toks[i + 1];
      const end = Math.max(k.startMs, Math.min(k.endMs, nx ? nx.startMs : k.endMs));
      const n = k.text.length;
      for (let c = 0; c < n; c++) times.push(Math.round(k.startMs + ((end - k.startMs) * c) / n));
      text += sep + k.text;
    });
    const last = toks[toks.length - 1];
    const maxMs = /[。！？!?]|\.(\s|$)/.test(text) ? MAX_MS_PUNCT : MAX_MS;
    return { text, times, tokenStarts, maxMs, endMs: Math.max(last.startMs, Math.min(last.endMs, nextStartMs)) };
  }

  /** 这条字幕轨的语速（每字毫秒）：ASR token 开始时间差 ÷ 字数 的中位数（停顿是少数，中位数不受影响） */
  function charRate(toks) {
    const r = [];
    for (let i = 0; i + 1 < toks.length; i++) if (!toks[i].line) r.push((toks[i + 1].startMs - toks[i].startMs) / Math.max(1, countChars(toks[i].text)));
    if (r.length < 5) return CHAR_MS;
    r.sort((a, b) => a - b);
    return Math.min(400, Math.max(40, r[r.length >> 1]));
  }

  /** 两个 token 之间的停顿：人工字幕用行与行的空档；ASR 用开始时间差扣掉估计的发音长度 */
  function pauseBetween(k, nx, rate) {
    if (k.line) return nx.startMs - k.endMs;
    return nx.startMs - k.startMs - countChars(k.text) * rate;
  }

  /** (a) 依停顿（和韩语语尾）把 token 切成话段 */
  function splitByPauses(toks, lang) {
    const korean = /^ko/i.test(lang);
    const rate = charRate(toks);
    /** @type {CaptionEvent[][]} */
    const groups = [];
    let cur = [];
    toks.forEach((k, i) => {
      cur.push(k);
      const nx = toks[i + 1];
      if (!nx) return;
      const p = pauseBetween(k, nx, rate);
      if (p >= PAUSE_MS || (korean && KO_FINAL.test(k.text) && p >= KO_PAUSE_MS) || (k.line && SENT_END.test(k.text) && p >= 0)) {
        groups.push(cur);
        cur = [];
      }
    });
    if (cur.length) groups.push(cur);
    return groups;
  }

  let sentenceSegmenter = null;
  /** (b) 句末标点切句：Intl.Segmenter（没有就用标点正则） → 每句在 run.text 里的 [起, 迄) */
  function sentenceRanges(text, lang) {
    /** @type {[number, number][]} */
    const out = [];
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      try {
        sentenceSegmenter ??= new Map();
        const key = lang || "und";
        if (!sentenceSegmenter.has(key)) sentenceSegmenter.set(key, new Intl.Segmenter(lang || undefined, { granularity: "sentence" }));
        for (const s of sentenceSegmenter.get(key).segment(text)) out.push([s.index, s.index + s.segment.length]);
        return out;
      } catch { /* 不支援的语言标签：改用正则 */ }
    }
    const re = /[^。！？!?…]+[。！？!?…]*["'」』）)]*\s*/g;
    let m;
    while ((m = re.exec(text))) { if (!m[0]) break; out.push([m.index, m.index + m[0].length]); }
    return out.length ? out : [[0, text.length]];
  }

  const tooLong = (run, a, b) => countChars(run.text.slice(a, b)) > MAX_CHARS || timeAt(run, b) - run.times[a] > run.maxMs;
  const timeAt = (run, i) => (i < run.times.length ? run.times[i] : run.endMs);

  /** (c) 太长就找最好的切点：逗号类最优先，其次字间停顿最长，靠近中间；递回直到符合上限 */
  function splitToCaps(run, a, b, out) {
    if (!tooLong(run, a, b) || b - a < 2) { out.push([a, b]); return; }
    let best = -1, bestScore = -Infinity;
    const mid = (a + b) / 2;
    for (let i = a + 1; i < b; i++) {
      if (/\s/.test(run.text[i - 1]) && /\s/.test(run.text[i])) continue;
      const left = run.text.slice(a, i);
      if (countChars(left) < MIN_CHARS || countChars(run.text.slice(i, b)) < MIN_CHARS) continue;
      let score = -Math.abs(i - mid) / (b - a); // 0（正中间）~ -0.5
      if (SOFT_BREAK.test(run.text[i - 1])) score += 1;
      if (run.tokenStarts.has(i) || /\s/.test(run.text[i - 1])) score += 0.6;
      else if (!/\s/.test(run.text[i]) && !NO_SPACE_CHAR.test(run.text[i])) score -= 2; // 不切断韩文 / 拉丁单字
      if (JA_PARTICLE_END.test(run.text[i - 1]) && !HIRAGANA.test(run.text[i])) score += 0.4;
      score += Math.min(1, Math.max(0, timeAt(run, i) - run.times[i - 1] - CHAR_MS) / PAUSE_MS) * 0.8;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    if (best < 0) best = Math.floor(mid);
    splitToCaps(run, a, best, out);
    splitToCaps(run, best, b, out);
  }

  /** 太短的碎片并回相邻句（合并后不超过上限才并） */
  function mergeFragments(run, ranges) {
    const out = [];
    for (const r of ranges) {
      const prev = out[out.length - 1];
      if (prev && (countChars(run.text.slice(r[0], r[1])) < MIN_CHARS || countChars(run.text.slice(prev[0], prev[1])) < MIN_CHARS) && !tooLong(run, prev[0], r[1])) prev[1] = r[1];
      else out.push([...r]);
    }
    return out;
  }

  /** @param {CaptionEvent[]} toks @param {string} lang @returns {Segment[]} */
  function segmentUnspaced(toks, lang) {
    /** @type {Segment[]} */
    const out = [];
    const groups = splitByPauses(toks, lang);
    groups.forEach((group, gi) => {
      const run = toRun(group, groups[gi + 1]?.[0].startMs);
      /** @type {[number, number][]} */
      const ranges = [];
      for (const [a, b] of sentenceRanges(run.text, lang)) splitToCaps(run, a, b, ranges);
      for (const [a, b] of mergeFragments(run, ranges)) {
        const raw = run.text.slice(a, b);
        const text = raw.trim();
        if (!text) continue;
        const lead = raw.length - raw.trimStart().length;
        out.push({ text, startMs: run.times[a + lead], endMs: Math.max(run.times[a + lead], timeAt(run, b)) });
      }
    });
    return out;
  }

  /** 句子之间不留空档：显示到下一句开始（最多多留 LINGER_MS） */
  function linger(segs) {
    for (let i = 0; i < segs.length - 1; i++) segs[i].endMs = Math.max(segs[i].endMs, Math.min(segs[i + 1].startMs, segs[i].endMs + LINGER_MS));
    return segs;
  }

  // 字幕档里的 HTML 实体（不用 innerHTML：YouTube 启用 Trusted Types）
  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  const decode = (s) => s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m);

  /**
   * 字幕事件 → 句子。依开始时间排序、去掉 [Music] 等噪音、解 HTML 实体。
   * @param {CaptionEvent[]} events
   * @param {string} lang  字幕轨语言（BCP-47，例如 "ja"、"ko"、"en-US"）
   * @returns {Segment[]}
   */
  function segmentCaptions(events, lang = "") {
    const toks = (events || [])
      .map((e) => ({ ...e, text: decode(String(e.text || "")).replace(/\s+/g, " ").trim() }))
      .filter((k) => k.text && !NOISE.test(k.text) && Number.isFinite(k.startMs))
      .map((k) => ({ ...k, endMs: Number.isFinite(k.endMs) ? Math.max(k.endMs, k.startMs) : k.startMs }))
      .sort((a, b) => a.startMs - b.startMs);
    if (!toks.length) return [];
    return linger(NO_SPACE_LANG.test(lang) ? segmentUnspaced(toks, lang) : segmentSpaced(toks));
  }

  /**
   * json3 字幕 → 事件（ASR 一个 seg 一个 token；人工字幕一行一个事件，line=true）
   * @param {{ events?: any[] }} data
   * @returns {CaptionEvent[]}
   */
  function eventsFromJson3(data) {
    /** @type {CaptionEvent[]} */
    const toks = [];
    for (const ev of data?.events || []) {
      if (!ev.segs) continue;
      const line = ev.segs.length === 1 && !ev.segs[0].tOffsetMs;
      for (const sg of ev.segs) {
        const text = (sg.utf8 || "").replace(/\n/g, " ");
        if (!text.trim()) continue;
        toks.push({ startMs: (ev.tStartMs || 0) + (sg.tOffsetMs || 0), endMs: (ev.tStartMs || 0) + (ev.dDurationMs || 0), text: text.trim(), line });
      }
    }
    return toks;
  }

  const api = Object.freeze({ segmentCaptions, eventsFromJson3, usesUnspacedRules: (lang) => NO_SPACE_LANG.test(lang || ""),
    LIMITS: Object.freeze({ PAUSE_MS, MAX_MS, MAX_MS_PUNCT, MAX_CHARS, MIN_CHARS }) });
  g.FTSegment = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api; // eslint-disable-line no-undef -- Node（测试）
})(typeof self !== "undefined" ? self : globalThis);
