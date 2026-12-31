(function (g) {
  if (g.FTEnrich) return;

  const SECTIONS = Object.freeze(["tr", "ipa", "link", "vocab"]);
  const MAX_WORDS = 8;

  const TR_SYSTEM =
    "Translate the user's English into natural Traditional Chinese as used in Taiwan (台灣用語). Output only the translation.";
  const trSystem = (lang, name = "") =>
    !lang || lang === "en"
      ? TR_SYSTEM
      : `Translate the following text (source language: ${name || lang || "auto-detect"}; it may mix languages — auto-detect) into natural Traditional Chinese as used in Taiwan (台灣用語). Output only the translation.`;
  const maxTokensFor = (text, cap = 1024) => {
    const t = String(text || "");
    const words = t.split(/\s+/).filter(Boolean).length;
    const cjk = (t.match(/[\u3040-\u30ff\uac00-\ud7af\u3400-\u9fff]/g) || []).length;
    return Math.min(cap, 40 + Math.max(words * 4, cjk * 2));
  };

  const LINK_SYSTEM = `You teach American English connected speech to Taiwanese learners.
A rule engine already listed some features of the user's text ("Found"). Add only important features it MISSED or got WRONG (linking, flap t, elision, assimilation/palatalization, h-dropping), max 6. Output {"k":[]} if nothing to add.
Output only JSON: {"k":[{"s":"<exact span copied from the text>","i":"<IPA of the span as spoken>","r":"<rule in 繁體中文: 連讀/閃音/腭化/省音/弱讀/滑音/同輔音合併/縮讀/h 弱化>","n":"<one short 繁體中文 note>"}]}`;

  const linkPrompt = (text, rules) =>
    `Text: ${text}\nFound: ${rules.map((l) => l.span).join("; ") || "(none)"}`;
  function mergeLinking(rules, llm) {
    const key = (x) => x.span.toLowerCase();
    const byLlm = new Map(llm.map((x) => [key(x), { ...x, ai: true }]));
    const merged = rules.map((r) => byLlm.get(key(r)) || r);
    for (const [k, x] of byLlm) if (!rules.some((r) => key(r) === k)) merged.push(x);
    return merged.slice(0, 14);
  }

  const PICK_SYSTEM = `For each numbered word, choose the dictionary sense that matches its meaning in the given text.
Output only JSON mapping word number to sense number, e.g. {"1":2,"2":1}. If no sense fits, give a short 繁體中文 gloss (≤8 characters) instead of a number.`;

  const GLOSS_SYSTEM = `For each listed word, give its meaning in the given text as a short 繁體中文（台灣用語） gloss (≤10 characters).
Output only JSON: {"1":"...","2":"..."}`;

  function splitSenses(meaning) {
    return String(meaning || "")
      .split(/[；;\n]|\\r|\\n/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  const needsPick = (w) => (w.senses?.length || 0) > 1;

  function vocabFromLocal(localWords) {
    return (localWords || []).slice(0, MAX_WORDS).map((w) => {
      const senses = splitSenses(w.meaning);
      return {
        word: w.word,
        lemma: w.lemma,
        ipa: w.ipa,
        pos: w.pos,
        senses,
        pick: 0,
        meaning: senses[0] || w.meaning || "",
      };
    });
  }

  function pickPrompt(text, words) {
    const list = words
      .map((w, i) => `${i + 1}. ${w.word}\n` + w.senses.map((s, k) => `   ${k + 1}) ${s}`).join("\n"))
      .join("\n");
    return `Text: ${text}\n\nWords:\n${list}`;
  }
  const glossPrompt = (text, words) =>
    `Text: ${text}\n\nWords:\n${words.map((w, i) => `${i + 1}. ${w.word}`).join("\n")}`;

  function applyPicks(words, picks) {
    return words.map((w, i) => {
      const p = picks?.[String(i + 1)];
      if (typeof p === "number" && w.senses[p - 1]) return { ...w, pick: p - 1, meaning: w.senses[p - 1] };
      if (typeof p === "string" && /^\d+$/.test(p) && w.senses[+p - 1])
        return { ...w, pick: +p - 1, meaning: w.senses[+p - 1] };
      if (typeof p === "string" && p.trim()) return { ...w, pick: -1, meaning: p.trim(), custom: true };
      return w;
    });
  }

  function parseLinking(obj, text) {
    const lower = text.toLowerCase();
    return (Array.isArray(obj?.k) ? obj.k : [])
      .filter((x) => x && typeof x.s === "string" && lower.includes(x.s.toLowerCase()))
      .slice(0, 12)
      .map((x) => ({
        span: text.substr(lower.indexOf(x.s.toLowerCase()), x.s.length),
        ipa: String(x.i || ""),
        rule: String(x.r || ""),
        note: String(x.n || ""),
      }));
  }

  const OOV_SYSTEM = `Give the General American IPA (with primary stress mark ˈ) for each word. Output only JSON {"word":"ipa"}.`;
  function fillOovIpa(ipaText, map) {
    return String(ipaText).replace(/[a-z']+/g, (w) =>
      map && typeof map[w] === "string" && map[w] ? map[w].replace(/^\/|\/$/g, "") : w,
    );
  }

  const cleanTranslation = (s) =>
    String(s || "")
      .trim()
      .replace(/^["「『]+|["」』]+$/g, "")
      .trim();

  g.FTEnrich = {
    SECTIONS,
    MAX_WORDS,
    TR_SYSTEM,
    trSystem,
    maxTokensFor,
    LINK_SYSTEM,
    PICK_SYSTEM,
    GLOSS_SYSTEM,
    OOV_SYSTEM,
    fillOovIpa,
    linkPrompt,
    mergeLinking,
    splitSenses,
    needsPick,
    vocabFromLocal,
    pickPrompt,
    glossPrompt,
    applyPicks,
    parseLinking,
    cleanTranslation,
  };
})(typeof self !== "undefined" ? self : globalThis);
