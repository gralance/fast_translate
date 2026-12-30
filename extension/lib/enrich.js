// FTEnrich：划词卡片各区块的提示词与输出解析（纯函数，可在 node 单元测试）
// 区块：tr 翻译 · ipa 标准/连读音标（本地词典）· link 连音 · vocab 生词（词典候选义项 + 依语境挑选）
(function (g) {
  if (g.FTEnrich) return;

  const SECTIONS = Object.freeze(["tr", "ipa", "link", "vocab"]);
  const MAX_WORDS = 8; // 生词上限：卡片不要太长，挑选请求也保持短

  const TR_SYSTEM = "Translate the user's English into natural Traditional Chinese as used in Taiwan (台灣用語). Output only the translation.";
  // 非英文（日文、西班牙文……或混合语言）：说明来源语言，无法确定就请模型自行侦测
  const trSystem = (lang, name = "") => (!lang || lang === "en" ? TR_SYSTEM
    : `Translate the following text (source language: ${name || lang || "auto-detect"}; it may mix languages — auto-detect) into natural Traditional Chinese as used in Taiwan (台灣用語). Output only the translation.`);
  // 输出 token 上限：中文约 2–3 token/英文词；日文/韩文等没有空白的文字按字数估
  const maxTokensFor = (text, cap = 1024) => {
    const t = String(text || "");
    const words = t.split(/\s+/).filter(Boolean).length;
    const cjk = (t.match(/[\u3040-\u30ff\uac00-\ud7af\u3400-\u9fff]/g) || []).length;
    return Math.min(cap, 40 + Math.max(words * 4, cjk * 2));
  };

  // 连音：短 JSON 键，输出精简
  const LINK_SYSTEM = `You teach American English connected speech to Taiwanese learners.
A rule engine already listed some features of the user's text ("Found"). Add only important features it MISSED or got WRONG (linking, flap t, elision, assimilation/palatalization, h-dropping), max 6. Output {"k":[]} if nothing to add.
Output only JSON: {"k":[{"s":"<exact span copied from the text>","i":"<IPA of the span as spoken>","r":"<rule in 繁體中文: 連讀/閃音/腭化/省音/弱讀/滑音/同輔音合併/縮讀/h 弱化>","n":"<one short 繁體中文 note>"}]}`;

  const linkPrompt = (text, rules) => `Text: ${text}\nFound: ${rules.map((l) => l.span).join("; ") || "(none)"}`;
  // 大模型结果覆盖同一片段的规则结果，其余附加；标记来源
  function mergeLinking(rules, llm) {
    const key = (x) => x.span.toLowerCase();
    const byLlm = new Map(llm.map((x) => [key(x), { ...x, ai: true }]));
    const merged = rules.map((r) => byLlm.get(key(r)) || r);
    for (const [k, x] of byLlm) if (!rules.some((r) => key(r) === k)) merged.push(x);
    return merged.slice(0, 14);
  }

  // 生词释义：依语境从候选义项挑一个（只回编号），都不合适才写一个短释义
  const PICK_SYSTEM = `For each numbered word, choose the dictionary sense that matches its meaning in the given text.
Output only JSON mapping word number to sense number, e.g. {"1":2,"2":1}. If no sense fits, give a short 繁體中文 gloss (≤8 characters) instead of a number.`;

  // 对照组：大模型从零写释义
  const GLOSS_SYSTEM = `For each listed word, give its meaning in the given text as a short 繁體中文（台灣用語） gloss (≤10 characters).
Output only JSON: {"1":"...","2":"..."}`;

  // 词典释义 "v. 取樣；n. 樣品, 樣本" → 候选义项（按「；」或换行分）
  function splitSenses(meaning) {
    return String(meaning || "")
      .split(/[；;\n]|\\r|\\n/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  // 只有一个义项的词不需要大模型
  const needsPick = (w) => (w.senses?.length || 0) > 1;

  function vocabFromLocal(localWords) {
    return (localWords || []).slice(0, MAX_WORDS).map((w) => {
      const senses = splitSenses(w.meaning);
      return { word: w.word, lemma: w.lemma, ipa: w.ipa, pos: w.pos, senses, pick: 0, meaning: senses[0] || w.meaning || "" };
    });
  }

  function pickPrompt(text, words) {
    const list = words.map((w, i) => `${i + 1}. ${w.word}\n` + w.senses.map((s, k) => `   ${k + 1}) ${s}`).join("\n")).join("\n");
    return `Text: ${text}\n\nWords:\n${list}`;
  }
  const glossPrompt = (text, words) => `Text: ${text}\n\nWords:\n${words.map((w, i) => `${i + 1}. ${w.word}`).join("\n")}`;

  // {"1":2,"2":"短释义"} → 更新 words（只改需要挑的那些）；回传新阵列
  function applyPicks(words, picks) {
    return words.map((w, i) => {
      const p = picks?.[String(i + 1)];
      if (typeof p === "number" && w.senses[p - 1]) return { ...w, pick: p - 1, meaning: w.senses[p - 1] };
      if (typeof p === "string" && /^\d+$/.test(p) && w.senses[+p - 1]) return { ...w, pick: +p - 1, meaning: w.senses[+p - 1] };
      if (typeof p === "string" && p.trim()) return { ...w, pick: -1, meaning: p.trim(), custom: true };
      return w;
    });
  }

  // 连音输出 {"k":[...]} → 卡片用的格式；span 必须出现在原文里
  function parseLinking(obj, text) {
    const lower = text.toLowerCase();
    return (Array.isArray(obj?.k) ? obj.k : [])
      .filter((x) => x && typeof x.s === "string" && lower.includes(x.s.toLowerCase()))
      .slice(0, 12)
      .map((x) => ({ span: text.substr(lower.indexOf(x.s.toLowerCase()), x.s.length), ipa: String(x.i || ""), rule: String(x.r || ""), note: String(x.n || "") }));
  }

  // 词典查不到的词：请大模型只给这几个词的美式 IPA
  const OOV_SYSTEM = `Give the General American IPA (with primary stress mark ˈ) for each word. Output only JSON {"word":"ipa"}.`;
  // 把 ipa 字串中以原文显示的未登录词换成 IPA（只换整个词）
  function fillOovIpa(ipaText, map) {
    return String(ipaText).replace(/[a-z']+/g, (w) => (map && typeof map[w] === "string" && map[w] ? map[w].replace(/^\/|\/$/g, "") : w));
  }

  // 翻译输出：去掉引号与多余段落
  const cleanTranslation = (s) => String(s || "").trim().replace(/^["「『]+|["」』]+$/g, "").trim();

  g.FTEnrich = { SECTIONS, MAX_WORDS, TR_SYSTEM, trSystem, maxTokensFor, LINK_SYSTEM, PICK_SYSTEM, GLOSS_SYSTEM,
    OOV_SYSTEM, fillOovIpa, linkPrompt, mergeLinking, splitSenses, needsPick, vocabFromLocal, pickPrompt, glossPrompt, applyPicks, parseLinking, cleanTranslation };
})(typeof self !== "undefined" ? self : globalThis);
