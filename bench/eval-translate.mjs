// Translation sanity check for ja/ko captions with the local HY-MT1.5-1.8B model (npm run eval:translate).
// Starts its OWN lecture-transcriber instance on free ports (never 5317–5320) with temp dirs, and stops it at the end.
// For each Tatoeba sentence (bench/data, CC BY 2.0 FR): translate (a) the whole sentence, (b) the sentence cut in two
// halves translated separately (what a caption fragment gets), and score both with chrF against the Tatoeba Chinese
// reference. Reference and output are both converted with OpenCC s2twp first (the extension does the same), so
// Simplified vs Traditional script differences do not count as errors.
//   LT_DIR=../lecture-transcriber N=50 node bench/eval-translate.mjs
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import * as L from "../tests/e2e/lib.mjs";

const require = createRequire(import.meta.url);
globalThis.OpenCC = require("../extension/lib/vendor/opencc-cn2t.js");
require("../extension/lib/zhtw.js");
const { toTaiwan } = globalThis.FTZh;

const HERE = path.dirname(new URL(import.meta.url).pathname);
const LT_DIR = process.env.LT_DIR || path.resolve(L.REPO, "../lecture-transcriber");
const MODEL = "HY-MT1.5-1.8B-Q8_0.gguf";
const N = +(process.env.N || 50);

// ---------- chrF (Popović 2015): character n-grams 1..6, beta = 2, whitespace ignored ----------
function ngrams(s, n) { const m = new Map(); for (let i = 0; i + n <= s.length; i++) { const g = s.slice(i, i + n); m.set(g, (m.get(g) || 0) + 1); } return m; }
function chrfStats(hyp, ref) {
  const h = [...hyp.replace(/\s+/g, "")].join(""), r = [...ref.replace(/\s+/g, "")].join("");
  const st = [];
  for (let n = 1; n <= 6; n++) {
    const H = ngrams(h, n), R = ngrams(r, n);
    let m = 0; for (const [g, c] of H) m += Math.min(c, R.get(g) || 0);
    st.push([m, Math.max(0, h.length - n + 1), Math.max(0, r.length - n + 1)]);
  }
  return st;
}
function chrfFromStats(stats, beta = 2) {
  let P = 0, R = 0, k = 0;
  for (let n = 0; n < 6; n++) {
    const [m, hc, rc] = stats.reduce((a, s) => [a[0] + s[n][0], a[1] + s[n][1], a[2] + s[n][2]], [0, 0, 0]);
    if (!hc || !rc) continue;
    P += m / hc; R += m / rc; k++;
  }
  if (!k) return 0; P /= k; R /= k;
  return P + R ? (100 * (1 + beta * beta) * P * R) / (beta * beta * P + R) : 0;
}

// ---------- private app ----------
async function startApp() {
  if (!fs.existsSync(path.join(LT_DIR, "server.js")) || !fs.existsSync(path.join(LT_DIR, "models", MODEL))) throw new Error(`need ${LT_DIR}/server.js and models/${MODEL}`);
  const base = await L.freeBase(4);
  if (base >= 5317 && base <= 5320) throw new Error("refusing the user's port range");
  const dirs = [L.tmpDir("ft-eval-lectures-"), L.tmpDir("ft-eval-ltcfg-")];
  const proc = spawn(process.execPath, ["server.js"], { cwd: LT_DIR, detached: true, stdio: "ignore",
    env: { ...process.env, PORT: String(base), LECTURES_DIR: dirs[0], LT_CONFIG_DIR: dirs[1] } });
  const stop = async () => {
    try { process.kill(-proc.pid, "SIGTERM"); } catch { /* gone */ }
    await L.sleep(1500);
    try { process.kill(-proc.pid, "SIGKILL"); } catch { /* gone */ }
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  };
  const translate = async (text, lang) => {
    const r = await fetch(`http://127.0.0.1:${base}/api/ext/translate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, model: MODEL, lang }) });
    if (!r.ok) throw new Error(`translate ${r.status}`);
    return (await r.json()).text || "";
  };
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    try { await translate("おはようございます。", "ja"); return { translate, stop }; } catch { await L.sleep(500); }
  }
  await stop();
  throw new Error("private app did not come up within 120 s");
}

// cut roughly in the middle: Korean at a space, Japanese at a character (what a 3 s window / mid-word ASR cut does)
function halves(text, lang) {
  if (lang === "ko") { const w = text.split(" "); const k = Math.ceil(w.length / 2); return [w.slice(0, k).join(" "), w.slice(k).join(" ")]; }
  const cs = [...text]; const k = Math.ceil(cs.length / 2); return [cs.slice(0, k).join(""), cs.slice(k).join("")];
}

const T0 = Date.now();
const app = await startApp();
const results = {};
const examples = [];
try {
  for (const lang of ["ja", "ko"]) {
    const items = JSON.parse(fs.readFileSync(path.join(HERE, "data", `tatoeba-${lang}.json`), "utf8")).items.filter((x) => [...x.text].length >= (lang === "ja" ? 12 : 8)).slice(0, N);
    const whole = [], frag = [];
    let ms = 0;
    for (const it of items) {
      const ref = toTaiwan(it.zh);
      const t = Date.now();
      const w = toTaiwan(await app.translate(it.text, lang));
      ms += Date.now() - t;
      const [a, b] = halves(it.text, lang);
      const f = toTaiwan((await app.translate(a, lang)) + (await app.translate(b, lang)));
      whole.push(chrfStats(w, ref)); frag.push(chrfStats(f, ref));
      if (examples.filter((e) => e.lang === lang).length < 4) examples.push({ lang, src: it.text, id: it.id, author: it.author, ref, whole: w, halves: [a, b], frag: f });
    }
    results[lang] = { n: items.length, chrfWhole: chrfFromStats(whole), chrfFragments: chrfFromStats(frag), msPerSentence: Math.round(ms / items.length) };
    console.log(lang, results[lang]);
  }
} finally { await app.stop(); }

const md = [`<!-- generated by bench/eval-translate.mjs on ${new Date().toISOString().slice(0, 10)}; do not edit by hand -->`,
  "\n| source | sentences | chrF whole sentence | chrF two halves translated separately | ms / sentence (whole) |\n|---|---|---|---|---|",
  ...Object.entries(results).map(([l, r]) => `| ${l} → zh-TW | ${r.n} | **${r.chrfWhole.toFixed(1)}** | ${r.chrfFragments.toFixed(1)} | ${r.msPerSentence} |`),
  "\nExamples (Tatoeba sentence #id by author; reference = Tatoeba Chinese, s2twp):\n",
  "| source | reference | whole → model | halves → model |\n|---|---|---|---|",
  ...examples.map((e) => `| ${e.src} (#${e.id}, ${e.author}) | ${e.ref} | ${e.whole} | ${e.halves.join(" ⁄ ")} → ${e.frag} |`),
  `\nModel ${MODEL} via a private lecture-transcriber instance; runtime ${((Date.now() - T0) / 1000).toFixed(0)} s.`];
fs.writeFileSync(path.join(HERE, "translate-eval-results.md"), md.join("\n") + "\n");
console.log(md.join("\n"));
