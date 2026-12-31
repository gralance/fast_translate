// @ts-check
(function (g) {
  if (g.FTSegment) return;

  const PAUSE_MS = 700;
  const KO_PAUSE_MS = 300;
  const MAX_MS = 3000;
  const MAX_MS_PUNCT = 5000;
  const MAX_CHARS = 40;
  const MIN_CHARS = 4;
  const LINGER_MS = 1500;
  const CHAR_MS = 110;

  const NO_SPACE_LANG = /^(zh|yue|ja|ko|th|lo|km|my)/i;
  const NO_SPACE_CHAR =
    /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]/;
  const NOISE = /^[[(（［【♪].*[\])）］】♪]$|^♪+$/;
  const SENT_END = /[。！？!?…．.]["'」』）)\]]*$/;
  const SOFT_BREAK = /[、，,；;：:]/;
  const KO_FINAL = /(요|다|니다|까|죠|네|군요|세요|줘|야|지|자|어|아)$/;
  const JA_PARTICLE_END = /[はがをにでともへやてね]$/;
  const HIRAGANA = /^[\u3040-\u309f]/;

  const countChars = (s) => s.replace(/\s+/g, "").length;

  const joinSpaced = (toks) =>
    toks
      .map((k) => k.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .replace(/\s+([,.?!;:])/g, "$1")
      .trim();

  function shouldCutSpaced(k, nx, n, gap) {
    if (!nx || n >= 28 || gap > 1800) return true;
    if (/[.?!…]["')\]]?$/.test(k.text) && n >= 3) return true;
    if (n >= 18 && (/[,;:]$/.test(k.text) || gap > 700)) return true;
    return n >= 12 && !k.line && gap > 900;
  }

  const tokenGap = (k, nx) => (nx ? (k.line ? nx.startMs - k.endMs : nx.startMs - k.startMs) : Infinity);
  const wordCount = (toks) => toks.reduce((n, k) => n + k.text.split(" ").length, 0);

  function segmentSpaced(toks) {
    const out = [];
    let cur = [];
    toks.forEach((k, i) => {
      const nx = toks[i + 1];
      cur.push(k);
      if (!shouldCutSpaced(k, nx, wordCount(cur), tokenGap(k, nx))) return;
      const text = joinSpaced(cur);
      const endMs = nx ? Math.min(nx.startMs, Math.max(k.endMs, k.startMs + 400)) : k.endMs;
      if (text && !/^\[.*\]$/.test(text)) out.push({ text, startMs: cur[0].startMs, endMs });
      cur = [];
    });
    return out;
  }

  const seam = (a, b) => (!a || !b || NO_SPACE_CHAR.test(a.slice(-1)) || NO_SPACE_CHAR.test(b[0]) ? "" : " ");

  function toRun(toks, nextStartMs = Infinity) {
    let text = "";
    const times = [];
    const tokenStarts = new Set();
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
    return {
      text,
      times,
      tokenStarts,
      maxMs,
      endMs: Math.max(last.startMs, Math.min(last.endMs, nextStartMs)),
    };
  }

  function charRate(toks) {
    const r = [];
    for (let i = 0; i + 1 < toks.length; i++)
      if (!toks[i].line)
        r.push((toks[i + 1].startMs - toks[i].startMs) / Math.max(1, countChars(toks[i].text)));
    if (r.length < 5) return CHAR_MS;
    r.sort((a, b) => a - b);
    return Math.min(400, Math.max(40, r[r.length >> 1]));
  }

  function pauseBetween(k, nx, rate) {
    if (k.line) return nx.startMs - k.endMs;
    return nx.startMs - k.startMs - countChars(k.text) * rate;
  }

  function splitByPauses(toks, lang) {
    const korean = /^ko/i.test(lang);
    const rate = charRate(toks);
    const groups = [];
    let cur = [];
    toks.forEach((k, i) => {
      cur.push(k);
      const nx = toks[i + 1];
      if (!nx) return;
      const p = pauseBetween(k, nx, rate);
      if (
        p >= PAUSE_MS ||
        (korean && KO_FINAL.test(k.text) && p >= KO_PAUSE_MS) ||
        (k.line && SENT_END.test(k.text) && p >= 0)
      ) {
        groups.push(cur);
        cur = [];
      }
    });
    if (cur.length) groups.push(cur);
    return groups;
  }

  let sentenceSegmenter = null;
  function sentenceRanges(text, lang) {
    const out = [];
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      try {
        sentenceSegmenter ??= new Map();
        const key = lang || "und";
        if (!sentenceSegmenter.has(key))
          sentenceSegmenter.set(key, new Intl.Segmenter(lang || undefined, { granularity: "sentence" }));
        for (const s of sentenceSegmenter.get(key).segment(text))
          out.push([s.index, s.index + s.segment.length]);
        return out;
      } catch {}
    }
    const re = /[^。！？!?…]+[。！？!?…]*["'」』）)]*\s*/g;
    let m;
    while ((m = re.exec(text))) {
      if (!m[0]) break;
      out.push([m.index, m.index + m[0].length]);
    }
    return out.length ? out : [[0, text.length]];
  }

  const tooLong = (run, a, b) =>
    countChars(run.text.slice(a, b)) > MAX_CHARS || timeAt(run, b) - run.times[a] > run.maxMs;
  const timeAt = (run, i) => (i < run.times.length ? run.times[i] : run.endMs);

  const isSpace = (ch) => /\s/.test(ch);

  function cutScore(run, a, b, i) {
    const t = run.text;
    if (isSpace(t[i - 1]) && isSpace(t[i])) return -Infinity;
    if (countChars(t.slice(a, i)) < MIN_CHARS || countChars(t.slice(i, b)) < MIN_CHARS) return -Infinity;
    let score = -Math.abs(i - (a + b) / 2) / (b - a);
    if (SOFT_BREAK.test(t[i - 1])) score += 1;
    if (run.tokenStarts.has(i) || isSpace(t[i - 1])) score += 0.6;
    else if (!isSpace(t[i]) && !NO_SPACE_CHAR.test(t[i])) score -= 2;
    if (JA_PARTICLE_END.test(t[i - 1]) && !HIRAGANA.test(t[i])) score += 0.4;
    return score + Math.min(1, Math.max(0, timeAt(run, i) - run.times[i - 1] - CHAR_MS) / PAUSE_MS) * 0.8;
  }

  function bestCut(run, a, b) {
    let best = -1;
    let bestScore = -Infinity;
    for (let i = a + 1; i < b; i++) {
      const score = cutScore(run, a, b, i);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best < 0 ? Math.floor((a + b) / 2) : best;
  }

  function splitToCaps(run, a, b, out) {
    if (!tooLong(run, a, b) || b - a < 2) {
      out.push([a, b]);
      return;
    }
    const cut = bestCut(run, a, b);
    splitToCaps(run, a, cut, out);
    splitToCaps(run, cut, b, out);
  }

  function mergeFragments(run, ranges) {
    const out = [];
    for (const r of ranges) {
      const prev = out[out.length - 1];
      if (
        prev &&
        (countChars(run.text.slice(r[0], r[1])) < MIN_CHARS ||
          countChars(run.text.slice(prev[0], prev[1])) < MIN_CHARS) &&
        !tooLong(run, prev[0], r[1])
      )
        prev[1] = r[1];
      else out.push([...r]);
    }
    return out;
  }

  function segmentUnspaced(toks, lang) {
    const out = [];
    const groups = splitByPauses(toks, lang);
    groups.forEach((group, gi) => {
      const run = toRun(group, groups[gi + 1]?.[0].startMs);
      const ranges = [];
      for (const [a, b] of sentenceRanges(run.text, lang)) splitToCaps(run, a, b, ranges);
      for (const [a, b] of mergeFragments(run, ranges)) {
        const raw = run.text.slice(a, b);
        const text = raw.trim();
        if (!text) continue;
        const lead = raw.length - raw.trimStart().length;
        out.push({
          text,
          startMs: run.times[a + lead],
          endMs: Math.max(run.times[a + lead], timeAt(run, b)),
        });
      }
    });
    return out;
  }

  function linger(segs) {
    for (let i = 0; i < segs.length - 1; i++)
      segs[i].endMs = Math.max(segs[i].endMs, Math.min(segs[i + 1].startMs, segs[i].endMs + LINGER_MS));
    return segs;
  }

  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  const decode = (s) =>
    s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e) =>
      e[0] === "#"
        ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1))
        : (ENT[e.toLowerCase()] ?? m),
    );

  function segmentCaptions(events, lang = "") {
    const toks = (events || [])
      .map((e) => ({
        ...e,
        text: decode(String(e.text || ""))
          .replace(/\s+/g, " ")
          .trim(),
      }))
      .filter((k) => k.text && !NOISE.test(k.text) && Number.isFinite(k.startMs))
      .map((k) => ({ ...k, endMs: Number.isFinite(k.endMs) ? Math.max(k.endMs, k.startMs) : k.startMs }))
      .sort((a, b) => a.startMs - b.startMs);
    if (!toks.length) return [];
    return linger(NO_SPACE_LANG.test(lang) ? segmentUnspaced(toks, lang) : segmentSpaced(toks));
  }

  function eventsFromJson3(data) {
    const toks = [];
    for (const ev of data?.events || []) {
      if (!ev.segs) continue;
      const line = ev.segs.length === 1 && !ev.segs[0].tOffsetMs;
      for (const sg of ev.segs) {
        const text = (sg.utf8 || "").replace(/\n/g, " ");
        if (!text.trim()) continue;
        toks.push({
          startMs: (ev.tStartMs || 0) + (sg.tOffsetMs || 0),
          endMs: (ev.tStartMs || 0) + (ev.dDurationMs || 0),
          text: text.trim(),
          line,
        });
      }
    }
    return toks;
  }

  const api = Object.freeze({
    segmentCaptions,
    eventsFromJson3,
    /** Tells whether a caption language is written without spaces. */
    usesUnspacedRules: (lang) => NO_SPACE_LANG.test(lang || ""),
    LIMITS: Object.freeze({ PAUSE_MS, MAX_MS, MAX_MS_PUNCT, MAX_CHARS, MIN_CHARS }),
  });
  g.FTSegment = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api; // eslint-disable-line no-undef -- Node（测试）
})(typeof self !== "undefined" ? self : globalThis);
