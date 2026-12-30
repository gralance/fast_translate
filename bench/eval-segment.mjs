// Segmentation eval for YouTube Japanese / Korean captions (npm run eval:segment; < 1 min; no network).
//
// Ground truth: sentence boundaries of human-punctuated Tatoeba sentences (bench/data/tatoeba-*.json, CC BY 2.0 FR).
// We simulate caption tracks from that text, run the segmenters, and score the predicted boundaries:
//   - "asr":    punctuation stripped, text cut into tokens (ja: 1–4 chars, can cut inside words; ko: words),
//               grouped into 1–3 s events; timing from a speaking rate with jitter; at true sentence ends a pause
//               drawn from a lognormal (some ends get NO pause), plus random mid-sentence pauses
//   - "manual": punctuation kept, caption lines of 8–24 chars cut at random positions, 100–300 ms between lines
// Systems: lib/segment.js (new), the 0.7 English splitter (what yt.js used for spaced languages), fixed 3 s windows.
// Output: tables on stdout + bench/segment-eval-results.md + bench/segment-eval-results.json
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HERE = path.dirname(new URL(import.meta.url).pathname);
const { segmentCaptions, LIMITS } = require("../extension/lib/segment.js");

// ---------- utilities ----------
function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const squash = (s) => s.replace(/\s+/g, "");
const PUNCT = /[。、！？!?.,，「」『』（）()…・：:；;"'“”‘’~〜]/g;
const lognormal = (r, median, sigma) => { const u = Math.max(1e-9, r()), v = r(); return median * Math.exp(sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)); };
const pct = (a, q) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

// ---------- simulation ----------
const DEFAULT_SIM = { charsPerSec: { ja: 7.5, ko: 5.5 }, jitter: 0.3, endPauseMedian: 600, endPauseSigma: 0.5, pNoEndPause: 0.25, pMidPause: 0.04 };

/** One document = several consecutive sentences. Returns { events, truth: Set<offset>, sentences } (offsets in squashed text). */
function simulateAsr(sentences, lang, sim, r) {
  const events = [];
  const truth = new Set();
  let t = 0, offset = 0;
  const msPerChar = 1000 / sim.charsPerSec[lang];
  sentences.forEach((sent, si) => {
    const plain = sent.replace(PUNCT, lang === "ko" ? " " : "").replace(/\s+/g, " ").trim();
    if (!plain) return;
    // tokens: ko words; ja random 1–4 char pieces (ASR cuts anywhere)
    const toks = [];
    if (lang === "ko") toks.push(...plain.split(" "));
    else { const cs = [...plain.replace(/\s+/g, "")]; for (let i = 0; i < cs.length;) { const n = 1 + Math.floor(r() * 4); toks.push(cs.slice(i, i + n).join("")); i += n; } }
    toks.forEach((tok, k) => {
      const dur = [...tok].length * msPerChar * (1 + (r() * 2 - 1) * sim.jitter);
      events.push({ text: tok, startMs: Math.round(t), endMs: Math.round(t + dur) });
      t += dur;
      offset += squash(tok).length;
      const last = k === toks.length - 1;
      if (last && si < sentences.length - 1) t += r() < sim.pNoEndPause ? r() * 150 : lognormal(r, sim.endPauseMedian, sim.endPauseSigma);
      else if (!last) t += r() < sim.pMidPause ? 400 + r() * 800 : r() * 60;
    });
    truth.add(offset);
  });
  // YouTube ASR events cover 1–3 s; the player gives each word its own start time, so events stay word-level here
  return { events, truth, total: offset };
}

function simulateManual(sentences, lang, sim, r) {
  const text = sentences.map((s) => s.trim()).join(lang === "ko" ? " " : "");
  const truth = new Set();
  let off = 0;
  for (const s of sentences) { off += squash(s).length; truth.add(off); }
  const events = [];
  const chars = [...text];
  let t = 0;
  const msPerChar = 1000 / sim.charsPerSec[lang];
  for (let i = 0; i < chars.length;) {
    const n = 8 + Math.floor(r() * 17);
    const line = chars.slice(i, i + n).join("").trim();
    i += n;
    if (!line) continue;
    const dur = [...line].length * msPerChar;
    events.push({ text: line, startMs: Math.round(t), endMs: Math.round(t + dur), line: true });
    t += dur + 100 + r() * 200;
  }
  return { events, truth, total: off };
}

// ---------- systems ----------
const SYSTEMS = {
  "segment.js (new)": (ev, lang) => segmentCaptions(ev, lang),
  "0.7 English splitter": (ev) => segmentCaptions(ev, "en"),
  "fixed 3 s windows": (ev) => {
    const out = [];
    let cur = [];
    for (const e of [...ev].sort((a, b) => a.startMs - b.startMs)) {
      if (cur.length && e.startMs - cur[0].startMs >= 3000) { out.push(cur); cur = []; }
      cur.push(e);
    }
    if (cur.length) out.push(cur);
    return out.map((c) => ({ text: c.map((e) => e.text).join(""), startMs: c[0].startMs, endMs: c[c.length - 1].endMs }));
  },
};

// ---------- scoring ----------
function score(doc, segs) {
  const { events, truth, total } = doc;
  // token boundary offsets → index, for the ±1 event tolerance
  const tokEnds = [];
  let o = 0;
  for (const e of [...events].sort((a, b) => a.startMs - b.startMs)) { o += squash(e.text).length; tokEnds.push(o); }
  const tokIdx = (off) => { let lo = 0, hi = tokEnds.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (tokEnds[m] < off) lo = m + 1; else hi = m; } return lo; };
  const pred = [];
  o = 0;
  for (const s of segs) { o += squash(s.text).length; pred.push(o); }
  const preserved = o === total && squash(segs.map((s) => s.text).join("")) === squash([...events].sort((a, b) => a.startMs - b.startMs).map((e) => e.text).join(""));
  const P = new Set(pred.filter((x) => x < total)), T = new Set([...truth].filter((x) => x < total));
  const tpExact = [...P].filter((x) => T.has(x)).length;
  const tIdx = [...T].map(tokIdx), used = new Set();
  let tpTol = 0;
  for (const p of P) { const pi = tokIdx(p); const k = tIdx.findIndex((ti, j) => !used.has(j) && Math.abs(ti - pi) <= 1); if (k >= 0) { used.add(k); tpTol++; } }
  const monotonic = segs.every((s, i) => s.startMs <= s.endMs && (!i || segs[i - 1].startMs <= s.startMs));
  return { nPred: P.size, nTrue: T.size, tpExact, tpTol, preserved, monotonic,
    lens: segs.map((s) => squash(s.text).length), durs: segs.map((s, i) => Math.min(s.endMs, segs[i + 1]?.startMs ?? s.endMs) - s.startMs) };
}

const prf = (tp, np, nt) => { const p = np ? tp / np : 0, r = nt ? tp / nt : 0; return { p, r, f: p + r ? (2 * p * r) / (p + r) : 0 }; };
function aggregate(scores, r, maxMs) {
  const sum = (k, ss = scores) => ss.reduce((a, s) => a + s[k], 0);
  const f1 = (ss, k) => prf(sum(k, ss), sum("nPred", ss), sum("nTrue", ss)).f;
  const boot = (k) => { const fs = []; for (let b = 0; b < 1000; b++) { const ss = scores.map(() => scores[Math.floor(r() * scores.length)]); fs.push(f1(ss, k)); } fs.sort((a, b) => a - b); return [fs[25], fs[974]]; };
  const lens = scores.flatMap((s) => s.lens), durs = scores.flatMap((s) => s.durs);
  return {
    exact: { ...prf(sum("tpExact"), sum("nPred"), sum("nTrue")), ci: boot("tpExact") },
    tol: { ...prf(sum("tpTol"), sum("nPred"), sum("nTrue")), ci: boot("tpTol") },
    meanChars: mean(lens), p90Chars: pct(lens, 0.9), meanSec: mean(durs) / 1000, p90Sec: pct(durs, 0.9) / 1000,
    overCaps: lens.filter((l, i) => l > LIMITS.MAX_CHARS || durs[i] > maxMs).length / Math.max(1, lens.length),
    fragments: lens.filter((l) => l < 4).length / Math.max(1, lens.length),
    preserved: scores.every((s) => s.preserved), monotonic: scores.every((s) => s.monotonic), segments: lens.length,
  };
}

// ---------- run ----------
function loadSentences(lang) {
  const f = path.join(HERE, "data", `tatoeba-${lang}.json`);
  return JSON.parse(fs.readFileSync(f, "utf8")).items.map((x) => x.text.trim()).filter((s) => /[。！？!?.]$/.test(s));
}
function docs(sentences, size = 8) { const out = []; for (let i = 0; i + size <= sentences.length; i += size) out.push(sentences.slice(i, i + size)); return out; }

function evaluate(lang, cond, sim, seed = 1) {
  const r = rng(seed);
  const ds = docs(loadSentences(lang)).map((d) => (cond === "asr" ? simulateAsr : simulateManual)(d, lang, sim, r));
  const res = {};
  for (const [name, fn] of Object.entries(SYSTEMS)) res[name] = aggregate(ds.map((d) => score(d, fn(d.events, lang))), rng(seed + 7), cond === "asr" ? LIMITS.MAX_MS : LIMITS.MAX_MS_PUNCT);
  return { docs: ds.length, sentences: ds.reduce((n, d) => n + d.truth.size, 0), res };
}

const f2 = (x) => x.toFixed(2), f0 = (x) => (100 * x).toFixed(0) + "%";
const row = (name, a) => `| ${name} | ${f2(a.exact.f)} [${f2(a.exact.ci[0])}–${f2(a.exact.ci[1])}] | ${f2(a.tol.p)} / ${f2(a.tol.r)} / **${f2(a.tol.f)}** [${f2(a.tol.ci[0])}–${f2(a.tol.ci[1])}] | ${a.meanChars.toFixed(1)} / ${a.p90Chars} | ${a.meanSec.toFixed(1)} / ${a.p90Sec.toFixed(1)} | ${f0(a.overCaps)} | ${f0(a.fragments)} | ${a.preserved && a.monotonic ? "yes" : "NO"} |`;
const HEAD = "| system | F1 exact [95% CI] | P / R / F1 ±1 event [95% CI] | chars mean / P90 | sec mean / P90 | over caps | fragments <4 | text kept + monotonic |\n|---|---|---|---|---|---|---|---|";

const T0 = Date.now();
const md = [`<!-- generated by bench/eval-segment.mjs on ${new Date().toISOString().slice(0, 10)}; do not edit by hand -->`];
const json = {};
for (const lang of ["ja", "ko"]) {
  for (const cond of ["manual", "asr"]) {
    const { docs: nd, sentences, res } = evaluate(lang, cond, DEFAULT_SIM);
    json[`${lang}-${cond}`] = res;
    md.push(`\n### ${lang} · ${cond === "asr" ? "auto captions (no punctuation)" : "manual captions (punctuated)"} — ${sentences} sentences in ${nd} documents\n\n${HEAD}`);
    for (const [name, a] of Object.entries(res)) md.push(row(name, a));
  }
}
// sensitivity: how much do the ASR results depend on the pause assumptions?
md.push("\n### Sensitivity (ASR, segment.js only): F1 ±1 event for different pause assumptions\n");
md.push("| lang | pause at sentence end: none for | median end pause 400 ms | 700 ms | 1000 ms |\n|---|---|---|---|---|");
json.sensitivity = {};
for (const lang of ["ja", "ko"]) for (const pNo of [0, 0.25, 0.5]) {
  const cells = [400, 700, 1000].map((m) => evaluate(lang, "asr", { ...DEFAULT_SIM, pNoEndPause: pNo, endPauseMedian: m }).res["segment.js (new)"].tol.f);
  json.sensitivity[`${lang}|${pNo}`] = cells;
  md.push(`| ${lang} | ${f0(pNo)} of sentences | ${cells.map(f2).join(" | ")} |`);
}
md.push(`\nDefault simulation: ${JSON.stringify(DEFAULT_SIM)}. Caps: ${LIMITS.MAX_CHARS} chars, ${LIMITS.MAX_MS} ms without punctuation / ${LIMITS.MAX_MS_PUNCT} ms with. Runtime ${((Date.now() - T0) / 1000).toFixed(1)} s.`);
const out = md.join("\n") + "\n";
fs.writeFileSync(path.join(HERE, "segment-eval-results.md"), out);
fs.writeFileSync(path.join(HERE, "segment-eval-results.json"), JSON.stringify(json, null, 1) + "\n");
console.log(out);
