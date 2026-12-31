import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.join(HERE, "../extension");
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const MODELS = arg("--models", process.env.LT_MODELS || path.resolve("../lecture-transcriber/models"));
const PORT = +arg("--port", 5401);
const LLAMA = process.env.LLAMA_SERVER || "/opt/homebrew/bin/llama-server";
const DOT_LEAD_MS = 800;

const LT = arg("--lt", process.env.LT_DIR || path.resolve("../lecture-transcriber"));
const { splitSentences, EXT_LLAMA_ARGS } = await import(path.join(LT, "lib/ext-translate.js"));
const paras = JSON.parse(fs.readFileSync(path.join(HERE, "paragraphs.json"), "utf8"));
paras.push({
  text: paras[13].text + " " + paras[14].text,
  terms: [...paras[13].terms, ...paras[14].terms],
  link: [...paras[13].link, ...paras[14].link],
});
const words = (t) => t.split(/\s+/).length;

const pct = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const summary = (ms) => ({
  median: pct(ms, 0.5),
  p90: pct(ms, 0.9),
  click: Math.max(0, pct(ms, 0.9) - DOT_LEAD_MS),
});
const termHit = (out, terms) => terms.filter((t) => new RegExp(t).test(out)).length / terms.length;
const norm = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z' ]/g, "")
    .trim();
const linkRecall = (spans, ref) =>
  ref.filter((r) => spans.map(norm).some((g) => g.includes(norm(r)))).length / ref.length;

globalThis.self = globalThis;
await import(path.join(EXT, "lib/phon.js"));
const realFetch = globalThis.fetch;
globalThis.fetch = async (u) => ({ json: async () => JSON.parse(fs.readFileSync(u, "utf8")) });
let t0 = performance.now();
await self.FTPhon.load(path.join(EXT, "data/dict.json"), path.join(EXT, "data/cmu-extra.json"));
const dictLoadMs = performance.now() - t0;
globalThis.fetch = realFetch;

const rssMb = (pid) => {
  try {
    return Math.round(+String(require_ps(pid)) / 1024);
  } catch {
    return null;
  }
};
import { execSync } from "node:child_process";
const require_ps = (pid) => execSync(`ps -o rss= -p ${pid}`).toString().trim();
async function withLlama(file, args, fn) {
  const p = spawn(
    LLAMA,
    [
      "-m",
      path.join(MODELS, file),
      "--host",
      "127.0.0.1",
      "--port",
      String(PORT),
      "-ngl",
      "99",
      "-c",
      "2048",
      "-np",
      "1",
      "--no-webui",
      ...args,
    ],
    { stdio: "ignore" },
  );
  const start = Date.now();
  try {
    while (true) {
      try {
        if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break;
      } catch {}
      if (p.exitCode != null) throw new Error("llama-server exited");
      await new Promise((r) => setTimeout(r, 300));
    }
    const loadMs = Date.now() - start;
    await fn();
    return { loadMs, rssMb: rssMb(p.pid) };
  } finally {
    p.kill();
    await new Promise((r) => setTimeout(r, 1500));
  }
}
async function llamaChat(content, extra = {}) {
  const r = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content }],
      top_k: 20,
      top_p: 0.6,
      repeat_penalty: 1.05,
      temperature: 0.7,
      max_tokens: 1024,
      cache_prompt: true,
      ...extra,
    }),
  });
  return (await r.json()).choices?.[0]?.message?.content || "";
}
const TR_PROMPT = (t) => `把下面的文本翻譯成繁體中文（臺灣用語），不要額外解釋。\n\n${t}`;
const LINK_SYS = `List the American English connected-speech features (linking, flap t, elision, assimilation) in the text. Output only JSON {"k":[{"s":"exact span from the text","i":"IPA","r":"rule"}]}.`;
const parseJson = (s) => {
  const m = String(s).match(/\{[\s\S]*\}/);
  try {
    return m && JSON.parse(m[0]);
  } catch {
    return null;
  }
};

const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-6-luna";
const usage = { prompt: 0, completion: 0, calls: 0 };
async function openai(system, user, json) {
  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      reasoning_effort: "none",
      ...(json ? { response_format: { type: "json_object" } } : {}),
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  usage.prompt += j.usage?.prompt_tokens || 0;
  usage.completion += j.usage?.completion_tokens || 0;
  usage.calls++;
  return j.choices[0].message.content;
}

const results = { dictLoadMs: Math.round(dictLoadMs), rows: [] };
async function bench(section, engine, run, score) {
  const ms = [],
    scores = [],
    samples = [];
  for (const p of paras) {
    const a = performance.now();
    const out = await run(p.text);
    const m = performance.now() - a;
    ms.push(m);
    scores.push(score(out, p));
    samples.push({ words: words(p.text), ms: Math.round(m), out });
  }
  const s = summary(ms);
  const q = scores.reduce((x, y) => x + y, 0) / scores.length;
  results.rows.push({ section, engine, ...s, quality: +q.toFixed(2), samples });
  const f = (v) => String(Math.round(v)).padStart(5);
  console.log(
    `${section.padEnd(12)} ${engine.padEnd(14)} median ${f(s.median)} ms  p90 ${f(s.p90)} ms  click≈${f(s.click)} ms  quality ${q.toFixed(2)}`,
  );
}

console.log(`词典载入 ${results.dictLoadMs} ms（service worker / offscreen 启动时一次）`);
const A = (t) => self.FTPhon.analyze(t);
{
  const toks = [...new Set(paras.flatMap((p) => p.text.match(/[A-Za-z]+(?:'[A-Za-z]+)*/g)))];
  const info = toks.map((w) => ({ w, r: self.FTPhon.lookup(w) }));
  const noIpa = info.filter((x) => !x.r?.ipa).map((x) => x.w),
    noZh = info.filter((x) => !x.r?.meaning).map((x) => x.w);
  results.dictCoverage = {
    words: toks.length,
    ipa: 1 - noIpa.length / toks.length,
    zh: 1 - noZh.length / toks.length,
    noIpa,
    noZh,
    spot: info
      .filter((x) => x.w.length > 5)
      .slice(0, 50)
      .map((x) => `${x.w}\t/${x.r?.ipa || "?"}/\t${(x.r?.meaning || "?").slice(0, 50)}`),
  };
  console.log(
    `词典覆盖：${toks.length} 个不同单词，音标 ${(results.dictCoverage.ipa * 100).toFixed(1)}%（缺：${noIpa.join(", ")}），释义 ${(results.dictCoverage.zh * 100).toFixed(1)}%（缺：${noZh.join(", ")}）`,
  );
}
await bench(
  "ipa-std",
  "dict",
  async (t) => A(t),
  (o, p) => 1 - o.oov.length / words(p.text),
);
await bench(
  "word-ipa+zh",
  "dict",
  async (t) => A(t).words,
  (o) => (o.every((w) => w.ipa && w.meaning) ? 1 : 0),
);
await bench(
  "linking",
  "rules",
  async (t) =>
    A(t)
      .linking.filter((l) => l.rule !== "弱读")
      .map((l) => l.span),
  (o, p) => linkRecall(o, p.link),
);

const first = (o) => o.trim().split(/\n\s*\n/)[0];
const capTokens = (t) => Math.min(1024, 40 + words(t) * 4);
for (const [label, file] of [
  ["HY-MT-1.8B", "HY-MT1.5-1.8B-Q8_0.gguf"],
  ["Hunyuan-MT-7B", "Hunyuan-MT-7B.Q4_K_M.gguf"],
]) {
  if (!fs.existsSync(path.join(MODELS, file))) {
    console.log(`略过 ${label}：找不到 ${file}`);
    continue;
  }
  const a = await withLlama(file, [], async () => {
    let c = performance.now();
    await llamaChat(TR_PROMPT("Hello there."));
    results[label + " firstRequestMs"] = Math.round(performance.now() - c);
    await bench(
      "translation",
      `${label} 1slot whole`,
      async (t) => first(await llamaChat(TR_PROMPT(t))),
      (o, p) => termHit(o, p.terms),
    );
    await bench(
      "linking",
      label,
      async (t) =>
        parseJson(await llamaChat(`${LINK_SYS}\n\n${t}`, { temperature: 0.2, max_tokens: 600 }))?.k?.map(
          (x) => x.s,
        ) || [],
      (o, p) => linkRecall(o, p.link),
    );
  });
  const b = await withLlama(file, EXT_LLAMA_ARGS, async () => {
    await llamaChat(TR_PROMPT("Hello there."));
    await bench(
      "translation",
      `${label} 4slot whole`,
      async (t) => first(await llamaChat(TR_PROMPT(t), { max_tokens: capTokens(t) })),
      (o, p) => termHit(o, p.terms),
    );
    await bench(
      "translation",
      `${label} 4slot split`,
      async (t) => {
        const ss = splitSentences(t);
        return (
          await Promise.all(
            ss.map(async (x) => first(await llamaChat(TR_PROMPT(x), { max_tokens: capTokens(x) }))),
          )
        ).join("");
      },
      (o, p) => termHit(o, p.terms),
    );
  });
  console.log(
    `  ${label}：冷启动载入 ${a.loadMs} ms，第一个请求 ${results[label + " firstRequestMs"]} ms；RAM 1slot ${a.rssMb} MB，4slot+fa ${b.rssMb} MB`,
  );
  results[label] = { load1: a, load4: b };
}

if (process.env.OPENAI_API_KEY) {
  globalThis.self ??= globalThis;
  await import(path.join(EXT, "lib/enrich.js"));
  const E = self.FTEnrich;
  const oaJson = async (sys, user) => parseJson(await openai(sys, user, true));
  const vocab = (t) => E.vocabFromLocal(A(t).words);
  await bench(
    "translation",
    OPENAI_MODEL,
    (t) => openai(E.TR_SYSTEM, t),
    (o, p) => termHit(o, p.terms),
  );
  await bench(
    "linking",
    `${OPENAI_MODEL} from scratch`,
    async (t) => parseJson(await openai(LINK_SYS, t, true))?.k?.map((x) => x.s) || [],
    (o, p) => linkRecall(o, p.link),
  );
  await bench(
    "linking",
    `rules+${OPENAI_MODEL} refine`,
    async (t) => {
      const rules = A(t).linking;
      return E.mergeLinking(
        rules,
        E.parseLinking(await oaJson(E.LINK_SYSTEM, E.linkPrompt(t, rules)), t),
      ).map((x) => x.span);
    },
    (o, p) => linkRecall(o, p.link),
  );
  await bench(
    "word-sense",
    `dict+${OPENAI_MODEL} pick`,
    async (t) => {
      const w = vocab(t),
        amb = w.filter(E.needsPick);
      return amb.length
        ? E.applyPicks(amb, await oaJson(E.PICK_SYSTEM, E.pickPrompt(t, amb))).map(
            (x) => `${x.word}=${x.meaning}`,
          )
        : [];
    },
    () => 1,
  );
  await bench(
    "word-sense",
    `${OPENAI_MODEL} gloss`,
    async (t) => {
      const w = vocab(t);
      return w.length ? Object.values((await oaJson(E.GLOSS_SYSTEM, E.glossPrompt(t, w))) || {}) : [];
    },
    () => 1,
  );
  const OLD = `你是英语学习助手。针对英文段落只输出 JSON Lines：1. {"type":"translation","text":...} 2. {"type":"ipa","standard":...,"linked":...} 3. 每个连音一行 {"type":"linking","span","ipa","rule","note"} 4. 每个生词一行 {"type":"word","word","lemma","ipa","pos","meaning","context","example","example_zh"}`;
  await bench(
    "all-in-one",
    `${OPENAI_MODEL} single call`,
    (t) => openai(OLD, t),
    () => 1,
  );
  const three = paras.slice(6, 9);
  for (const effort of ["none", null]) {
    const ms = [];
    for (const p of three) {
      const a = performance.now();
      const r = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: OPENAI_MODEL,
          ...(effort ? { reasoning_effort: effort } : {}),
          messages: [
            { role: "system", content: E.TR_SYSTEM },
            { role: "user", content: p.text },
          ],
        }),
      });
      const j = await r.json();
      usage.prompt += j.usage?.prompt_tokens || 0;
      usage.completion += j.usage?.completion_tokens || 0;
      usage.calls++;
      ms.push(performance.now() - a);
    }
    results.rows.push({
      section: "translation",
      engine: `${OPENAI_MODEL} effort=${effort || "default"} (3 paras)`,
      ...summary(ms),
    });
    console.log(`translation effort=${effort || "default"} median ${Math.round(pct(ms, 0.5))} ms`);
  }
  results.openaiUsage = usage;
  console.log(`OpenAI 用量：${usage.calls} 次，输入 ${usage.prompt} tokens，输出 ${usage.completion} tokens`);
} else console.log("略过 OpenAI：没有设定 OPENAI_API_KEY");

fs.writeFileSync(path.join(HERE, "results.json"), JSON.stringify(results, null, 1));
console.log("明细：bench/results.json");
