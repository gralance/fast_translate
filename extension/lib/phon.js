(function (g) {
  const V = {
    AA: "ɑ",
    AE: "æ",
    AH: "ʌ",
    AO: "ɔ",
    AW: "aʊ",
    AY: "aɪ",
    EH: "ɛ",
    ER: "ɝ",
    EY: "eɪ",
    IH: "ɪ",
    IY: "i",
    OW: "oʊ",
    OY: "ɔɪ",
    UH: "ʊ",
    UW: "u",
  };
  const C = {
    B: "b",
    CH: "tʃ",
    D: "d",
    DH: "ð",
    F: "f",
    G: "ɡ",
    HH: "h",
    JH: "dʒ",
    K: "k",
    L: "l",
    M: "m",
    N: "n",
    NG: "ŋ",
    P: "p",
    R: "r",
    S: "s",
    SH: "ʃ",
    T: "t",
    TH: "θ",
    V: "v",
    W: "w",
    Y: "j",
    Z: "z",
    ZH: "ʒ",
  };
  const ONSET2 = new Set([
    "P R",
    "P L",
    "B R",
    "B L",
    "T R",
    "D R",
    "K R",
    "K L",
    "G R",
    "G L",
    "F R",
    "F L",
    "TH R",
    "S P",
    "S T",
    "S K",
    "S M",
    "S N",
    "S L",
    "S W",
    "K W",
    "T W",
    "SH R",
    "P Y",
    "B Y",
    "K Y",
    "F Y",
    "M Y",
    "HH Y",
    "V Y",
  ]);
  const STOPS = new Set(["P", "B", "T", "D", "K", "G"]);
  const isV = (a) => a in V;

  const WEAK = {
    a: "AH0",
    an: "AH0 N",
    the: "DH AH0",
    to: "T AH0",
    of: "AH0 V",
    and: "AH0 N",
    for: "F ER0",
    at: "AH0 T",
    can: "K AH0 N",
    was: "W AH0 Z",
    were: "W ER0",
    them: "DH AH0 M",
    from: "F R AH0 M",
    as: "AH0 Z",
    but: "B AH0 T",
    some: "S AH0 M",
    are: "ER0",
    have: "HH AH0 V",
    has: "HH AH0 Z",
    had: "HH AH0 D",
    your: "Y ER0",
    him: "HH IH0 M",
    her: "HH ER0",
    his: "HH IH0 Z",
    should: "SH AH0 D",
    would: "W AH0 D",
    could: "K AH0 D",
    or: "ER0",
    than: "DH AH0 N",
  };
  const WEAK_NOTE = {
    to: "to 弱读成 /tə/",
    and: "and 弱读成 /ən/，d 几乎不发音",
    of: "of 弱读成 /əv/，常只剩 /ə/",
    for: "for 弱读成 /fɚ/",
    can: "can 在句中弱读成 /kən/（重读 /kæn/ 常表示 can't 的对比）",
    have: "have 弱读，h 常脱落",
    was: "was 弱读成 /wəz/",
    from: "from 弱读成 /frəm/",
    them: "them 弱读成 /ðəm/，口语常只剩 /əm/",
    at: "at 弱读成 /ət/",
    are: "are 弱读成 /ɚ/",
    the: "the 弱读成 /ðə/（元音前读 /ði/）",
    your: "your 弱读成 /jɚ/",
    would: "would 弱读成 /wəd/",
    could: "could 弱读成 /kəd/",
    should: "should 弱读成 /ʃəd/",
    than: "than 弱读成 /ðən/",
    some: "some 在名词前弱读成 /səm/",
  };
  const H_WORDS = new Set(["he", "him", "his", "her", "have", "has", "had"]);
  const YOU = new Set(["you", "your", "yours", "you're", "you'll", "you've", "you'd", "yet"]);

  let D = null;

  function parse(arpa) {
    return arpa.split(" ").map((x) => {
      const m = x.match(/^([A-Z]+)([012])?$/);
      const a = m[1],
        s = m[2] == null ? null : +m[2];
      let ipa = V[a] || C[a] || "";
      if (a === "AH" && s === 0) ipa = "ə";
      if (a === "ER" && s === 0) ipa = "ɚ";
      return { a, s, ipa };
    });
  }

  function wordIPA(ph, stressMarks = true) {
    const nV = ph.filter((p) => isV(p.a)).length;
    const out = ph.map((p) => p.ipa);
    if (stressMarks && nV > 1) {
      const i = ph.findIndex((p) => p.s === 1);
      if (i > 0) {
        let j = i;
        if (j - 1 >= 0 && !isV(ph[j - 1].a)) {
          j--;
          if (j - 1 >= 0 && !isV(ph[j - 1].a) && ONSET2.has(ph[j - 1].a + " " + ph[j].a)) j--;
        }
        out[j] = "ˈ" + out[j];
      } else if (i === 0) out[0] = "ˈ" + out[0];
    }
    return out.join("");
  }

  const norm = (w) => w.toLowerCase().replace(/’/g, "'");
  const lemmaOf = (w) => (D.w[w] ? w : D.f[w] || w);
  const SIBILANT = new Set(["S", "Z", "SH", "ZH", "CH", "JH"]);
  const VOICELESS = new Set(["P", "T", "K", "F", "TH"]);
  const lastPhone = (arpa) => arpa.split(" ").pop().replace(/\d/, "");
  const baseOf = (w) => D.p[w] || null;
  function plural(base) {
    const L = lastPhone(base);
    return base + (SIBILANT.has(L) ? " IH0 Z" : VOICELESS.has(L) ? " S" : " Z");
  }
  function past(base) {
    const L = lastPhone(base);
    return (
      base +
      (L === "T" || L === "D" ? " IH0 D" : VOICELESS.has(L) || ["S", "SH", "CH"].includes(L) ? " T" : " D")
    );
  }
  function stems(w, suffix) {
    const st = w.slice(0, -suffix.length);
    const out = [st, st + "e"];
    if (/([b-df-hj-np-tv-z])\1$/.test(st)) out.push(st.slice(0, -1));
    if (suffix !== "ing" && st.endsWith("i")) out.push(st.slice(0, -1) + "y");
    return out;
  }
  function inflected(w) {
    if (/'s$/.test(w)) {
      const b = pronOf(w.slice(0, -2));
      return b && plural(b);
    }
    if (/s'$/.test(w)) return pronOf(w.slice(0, -1));
    for (const [suffix, make] of [
      ["ing", (b) => b + " IH0 NG"],
      ["ed", past],
      ["es", plural],
      ["s", plural],
    ]) {
      if (!w.endsWith(suffix) || w.length <= suffix.length + 1) continue;
      for (const st of stems(w, suffix)) {
        const b = baseOf(st);
        if (b) return make(b);
      }
    }
    return null;
  }
  function pronOf(w) {
    return D.p[w] || inflected(w);
  }

  /**
   * Looks up a word (or its lemma) in the local dictionary.
   * @param {string} word
   * @returns {{lemma: string, ipa: string, pos: string, meaning: string, rank: number, tags?: string}|null}
   */
  function lookup(word) {
    const w = norm(word);
    const lem = lemmaOf(w);
    const e = D.w[lem];
    const arpa = pronOf(lem) || pronOf(w);
    const ipa = arpa ? wordIPA(parse(arpa)) : e?.[4] || "";
    if (!e) return arpa ? { word, lemma: lem, ipa, meaning: "", rank: 0 } : null;
    const base = D.f[w] && D.w[D.f[w]];
    const ranks = [e[0], base?.[0]].filter((x) => x > 0);
    const rank = ranks.length ? Math.min(...ranks) : 0;
    const pos = e[1] || (e[2].match(/^([a-z]+\.)/)?.[1] ?? "");
    return { word, lemma: lem, ipa, pos, meaning: e[2], rank, tags: e[3] };
  }

  function tokenize(text) {
    const phrases = [];
    let cur = [];
    const re = /([A-Za-z]+(?:['’][A-Za-z]+)*)|([.,;:!?…"“”()[\]—–]|\s-\s)/g;
    let m;
    while ((m = re.exec(text))) {
      if (m[1]) cur.push({ orig: m[1], start: m.index, end: m.index + m[1].length });
      else if (cur.length) {
        phrases.push(cur);
        cur = [];
      }
    }
    if (cur.length) phrases.push(cur);
    return phrases;
  }

  function weakFormOf(lower, nextPron) {
    const nextV = nextPron && isV(nextPron.split(" ")[0].replace(/\d/, ""));
    if (lower === "the" && nextV) return { form: "DH IY0" };
    if (lower === "to" && nextV) return { form: "T UW0", noNote: true };
    if (lower === "a" && nextV) return { form: null };
    return { form: WEAK[lower] };
  }

  function toToken(t, i, ph) {
    const lower = norm(t.orig);
    const arpa = pronOf(lower) || pronOf(lemmaOf(lower));
    const citation = arpa ? parse(arpa) : null;
    let phones = citation;
    let weak = false;
    let noNote = t.noNote;
    if (WEAK[lower] && i < ph.length - 1) {
      const wf = weakFormOf(lower, ph[i + 1] && pronOf(norm(ph[i + 1].orig)));
      if (wf.noNote) noNote = true;
      if (wf.form) {
        phones = parse(wf.form);
        weak = true;
      }
    }
    return { ...t, lower, citation, phones: phones && phones.map((p) => ({ ...p })), weak, noNote };
  }

  function isVocabWord(info, threshold) {
    return info.rank > threshold || (info.rank === 0 && /gre|toefl|ielts/.test(info.tags || ""));
  }

  function collectVocab(toks, sentenceStart, threshold, seenLemma, words) {
    toks.forEach((t, i) => {
      const capitalized = /^[A-Z]/.test(t.orig) && !(sentenceStart && i === 0);
      if (capitalized || t.orig.length < 3) return;
      const info = lookup(t.orig);
      if (!info || !info.meaning || seenLemma.has(info.lemma) || !isVocabWord(info, threshold)) return;
      seenLemma.add(info.lemma);
      const { lemma, ipa, pos, meaning } = info;
      words.push({ type: "word", word: t.orig, lemma, ipa, pos, meaning, local: true });
    });
  }

  function hDropRule(b, L) {
    if (!(H_WORDS.has(b.lower) && b.weak && !isV(L.a) && b.phones[0].a === "HH" && b.phones[1])) return null;
    b.phones[0].ipa = "";
    return { rule: "h 弱化", note: `${b.lower} 在句中弱读时 h 脱落，前面的 ${L.ipa} 直接接上元音` };
  }

  function palatalRule(b, L) {
    const map = { T: "tʃ", D: "dʒ", S: "ʃ", Z: "ʒ" };
    L.ipa = "";
    b.phones[0].ipa = map[L.a];
    return { rule: "腭化", note: `${L.a.toLowerCase()} + y 融合成 /${map[L.a]}/` };
  }

  function flapRule(L, prev) {
    L.ipa = "ɾ";
    const note = `${L.a === "T" ? "t" : "d"} 夹在元音之间，美式读成轻快的 [ɾ]（像很快的 d）`;
    return {
      rule: prev ? prev.rule + "＋闪音" : "闪音",
      note: (prev?.note ? prev.note + "；" : "") + note,
    };
  }

  function vowelGlideRule(b, L, F) {
    if (["IY", "EY", "AY", "OY"].includes(L.a)) {
      b.phones[0].ipa = "ʲ" + F.ipa;
      return { rule: "滑音", note: "前一个元音以 /i/ 收尾，中间自然带出轻微的 /j/" };
    }
    if (["UW", "OW", "AW"].includes(L.a)) {
      b.phones[0].ipa = "ʷ" + F.ipa;
      return { rule: "滑音", note: "前一个元音以 /u/ 收尾，中间自然带出轻微的 /w/" };
    }
    if (L.a === "ER") return { rule: "r 连读", note: "r 音直接接到下一个元音" };
    return null;
  }

  const isTD = (x) => x.a === "T" || x.a === "D";
  const isElision = (a, L, P, F) =>
    isTD(L) && P && !isV(P.a) && P.a !== "R" && !isV(F.a) && a.phones.length > 2;
  const isUnreleased = (L, F) => STOPS.has(L.a) && (STOPS.has(F.a) || F.a === "CH" || F.a === "JH");

  function consonantRule(a, L, P, F, prev) {
    if (!isV(L.a) && isV(F.a)) {
      return prev || { rule: "连读", note: `词尾辅音 ${L.ipa} 直接接到下一个词的元音，听起来像一个词` };
    }
    if (!isV(L.a) && L.a === F.a) {
      L.ipa = "";
      return { rule: "同辅音合并", note: `两个 ${F.ipa} 只发一次，稍微拉长` };
    }
    if (isElision(a, L, P, F)) {
      L.ipa = "";
      return { rule: "省音", note: `辅音之间的 ${L.a.toLowerCase()} 通常省略不发` };
    }
    if (isUnreleased(L, F)) {
      L.ipa = L.ipa + "̚";
      return { rule: "不完全爆破", note: `${L.ipa.replace("̚", "")} 只做口型、不送气，紧接下一个辅音` };
    }
    return prev;
  }

  function linkRule(a, b) {
    const L = a.phones[a.phones.length - 1];
    const P = a.phones[a.phones.length - 2];
    const hDrop = hDropRule(b, L);
    const F = hDrop ? b.phones[1] : b.phones[0];
    if (["T", "D", "S", "Z"].includes(L.a) && YOU.has(b.lower)) return palatalRule(b, L);
    if (isTD(L) && P && (isV(P.a) || P.a === "R") && isV(F.a)) return flapRule(L, hDrop);
    if (isV(L.a) && isV(F.a)) return vowelGlideRule(b, L, F) || hDrop;
    return consonantRule(a, L, P, F, hDrop);
  }

  const isGap = (rule) => rule === "不完全爆破" || rule === "省音";

  function linkPhrase(toks, text, linking) {
    const joins = [];
    for (let i = 0; i < toks.length - 1; i++) {
      const a = toks[i];
      const b = toks[i + 1];
      joins[i] = " ";
      const found = a.phones && b.phones ? linkRule(a, b) : null;
      if (!found) continue;
      joins[i] = isGap(found.rule) ? " " : "‿";
      linking.push({
        type: "linking",
        span: text.slice(a.start, b.end),
        _a: a,
        _b: b,
        ...found,
        local: true,
      });
    }
    return joins;
  }

  function noteWeakForms(toks, weakSeen, linking) {
    for (const t of toks) {
      if (!t.weak || t.noNote || !WEAK_NOTE[t.lower] || weakSeen.has(t.lower) || weakSeen.size >= 4) continue;
      weakSeen.add(t.lower);
      linking.push({
        type: "linking",
        span: t.orig,
        _a: t,
        rule: "弱读",
        note: WEAK_NOTE[t.lower],
        local: true,
      });
    }
  }

  const tokenIpa = (t) => (t.phones ? wordIPA(t.phones, !t.weak) : t.lower);
  const standardIpa = (toks) => toks.map((t) => (t.citation ? wordIPA(t.citation) : t.lower)).join(" ");
  const linkedIpa = (toks, joins) =>
    toks.map((t, i) => tokenIpa(t) + (i < toks.length - 1 ? joins[i] : "")).join("");

  function finishLinking(linking) {
    const out = linking.map(({ _a, _b, ...l }) => ({
      ...l,
      ipa: _b ? tokenIpa(_a) + (isGap(l.rule) ? " " : "‿") + tokenIpa(_b) : tokenIpa(_a),
    }));
    return out.sort((x, y) => (x.rule === "弱读") - (y.rule === "弱读"));
  }

  const outOfVocabulary = (phrases) => [
    ...new Set(
      phrases
        .flat()
        .map((t) => norm(t.orig))
        .filter((w) => !pronOf(w) && !pronOf(lemmaOf(w))),
    ),
  ];

  const endsSentence = (text, ph) => {
    const end = ph[ph.length - 1].end;
    return /[.!?]\s*$/.test(text.slice(end, end + 2));
  };

  /**
   * Local phonetics analysis: standard and linked IPA, linking notes and vocabulary.
   * @param {string} text
   * @param {{threshold?: number}} [opts] word-frequency rank above which words count as vocabulary
   * @returns {{ipa: object, oov: string[], linking: object[], words: object[]}}
   */
  function analyze(text, opts = {}) {
    const threshold = opts.threshold ?? 8000;
    const phrases = tokenize(text);
    const linking = [];
    const stdParts = [];
    const linkParts = [];
    const weakSeen = new Set();
    const words = [];
    const seenLemma = new Set();
    let sentenceStart = true;
    for (const ph of phrases) {
      const toks = ph.map(toToken);
      collectVocab(toks, sentenceStart, threshold, seenLemma, words);
      sentenceStart = endsSentence(text, ph);
      const joins = linkPhrase(toks, text, linking);
      noteWeakForms(toks, weakSeen, linking);
      stdParts.push(standardIpa(toks));
      linkParts.push(linkedIpa(toks, joins));
    }
    return {
      ipa: { type: "ipa", standard: stdParts.join(" | "), linked: linkParts.join(" | "), local: true },
      oov: outOfVocabulary(phrases),
      linking: finishLinking(linking).slice(0, 12),
      words,
    };
  }

  /**
   * Converts an ARPAbet pronunciation to IPA.
   * @param {string} arpa
   * @returns {string}
   */
  const arpaToIpa = (arpa) => wordIPA(parse(arpa));

  g.FTPhon = {
    /**
     * Loads the dictionary JSON files once.
     * @param {string} url
     * @param {string} [extraUrl] extra pronunciations
     */
    async load(url, extraUrl) {
      if (D) return;
      const [d, extra] = await Promise.all([
        fetch(url).then((r) => r.json()),
        extraUrl ? fetch(extraUrl).then((r) => r.json()) : {},
      ]);
      d.p = Object.assign(extra, d.p);
      D = d;
    },
    arpaToIpa,
    get ready() {
      return !!D;
    },
    analyze,
    lookup: (w) => (D ? lookup(w) : null),
  };
})(self);
