// FastTranslate end-to-end suite: real Chrome + the real extension + a private lecture-transcriber instance.
// A case only passes when the CARD the user sees shows the expected content (translation, IPA, linking, errors).
//   npm run e2e:full                  all scenarios (npm run e2e is the fast smoke test) (local-model ones are skipped if ../lecture-transcriber is missing)
//   OPENAI_API_KEY=... npm run e2e    also runs the real LLM scenario (key read from env only, never from files)
//   E2E_UPGRADE_REFS="92f2981 2e16b11" npm run e2e    upgrade-path refs (default: 2e16b11)
// Never touches the user's Chrome profile or the user's app on :5317 — temp dirs and free ports only.
/* eslint-disable no-undef -- sw.evaluate() bodies run inside the extension service worker */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import * as L from "./lib.mjs";
import { runUpgrade, start404, summarize } from "./upgrade.mjs";

const T_START = Date.now();
const LT_DIR = process.env.LT_DIR || path.resolve(L.REPO, "../lecture-transcriber");
const LOCAL_MODEL = "HY-MT1.5-1.8B-Q8_0.gguf";
const SIMPLIFIED_ONLY = /[这们为说时国个来对会过还没么发学经现实]/;
const results = [];
const shotDir = L.tmpDir("ft-e2e-shots-");
const swLogs = [];
const add = (name, ok, detail = "", skip = false) => {
  results.push({ name, ok, detail, skip });
  console.log(`${skip ? "SKIP" : ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + String(detail).slice(0, 240) : ""}`);
};
const shot = (page, name) => page.screenshot({ path: path.join(shotDir, name.replace(/[^\w.-]+/g, "_") + ".png") }).catch(() => {});

// ---------- local static page with long paragraphs ----------
const LONG = [
  "When the old lighthouse keeper finally retired, the villagers gathered at the harbor to thank him for decades of patient service through countless winter storms.",
  "Scientists believe that the migration patterns of these birds are influenced by subtle changes in the Earth's magnetic field as well as by the position of the sun.",
  "If you want to improve your pronunciation, record yourself reading a short passage aloud every morning and compare it with a native speaker's version.",
  "The architect explained that natural light and an open floor plan would make the small apartment feel far more spacious than it actually is.",
  "Although the negotiations dragged on for several weeks, both companies eventually agreed on a compromise that protected their most important interests.",
  "A sudden drop in temperature turned the light rain into heavy snow, and within an hour most of the roads leading out of town were closed.",
  "Our neighbor grows an astonishing variety of vegetables in a garden that is not much larger than an ordinary parking space.",
  "Children who read for pleasure tend to develop a richer vocabulary and a deeper understanding of how stories are put together.",
  "The museum's new exhibition traces the history of navigation from ancient star charts to the satellite systems we rely on today.",
  "After a long and exhausting day at the office, she decided to walk home along the river instead of taking the crowded subway.",
  "Engineers are testing an inexpensive water filter that could provide clean drinking water to remote villages around the world.",
  "The orchestra rehearsed the difficult final movement again and again until every section of the ensemble played in perfect harmony.",
  "Before the invention of refrigeration, people preserved food by drying, salting, smoking, or storing it in cool underground cellars.",
  "He apologized for arriving late and explained that an accident on the highway had kept him stuck in traffic for almost an hour.",
];
const PAGE = `<!doctype html><meta charset=utf-8><title>ft e2e</title><body style="font:18px/1.7 Georgia;margin:40px;max-width:820px">
${LONG.map((t, i) => `<p id=p${i}>${t}</p>`).join("\n")}
<p id=long>${LONG.slice(0, 6).join(" ")}</p><div style="height:1200px"></div></body>`;
const staticSrv = http.createServer((q, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); r.end(PAGE); });
await new Promise((r) => staticSrv.listen(0, "127.0.0.1", r));
const LOCAL_URL = `http://127.0.0.1:${staticSrv.address().port}/`;
let localIdx = 0;
const nextLocal = () => localIdx++ % LONG.length;

// ---------- private lecture-transcriber instance (own port range, own temp dirs) ----------
let app = null, appBase = 0;
const appDirs = [];
async function startApp() {
  if (!fs.existsSync(path.join(LT_DIR, "server.js"))) return { ok: false, skip: true, why: `no app at ${LT_DIR}` };
  if (!fs.existsSync(path.join(LT_DIR, "models", LOCAL_MODEL))) return { ok: false, skip: true, why: `model ${LOCAL_MODEL} not downloaded` };
  appBase = await L.freeBase(4);
  const lectures = L.tmpDir("ft-e2e-lectures-"), cfg = L.tmpDir("ft-e2e-ltcfg-");
  appDirs.push(lectures, cfg);
  const log = fs.openSync(path.join(shotDir, "app.log"), "w");
  app = spawn(process.execPath, ["server.js"], { cwd: LT_DIR, detached: true, stdio: ["ignore", log, log],
    env: { ...process.env, PORT: String(appBase), LECTURES_DIR: lectures, LT_CONFIG_DIR: cfg } });
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    try {
      const r = await fetch(`http://127.0.0.1:${appBase}/api/ext/translate`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Good morning, everyone.", model: LOCAL_MODEL }) });
      if (r.ok) { const j = await r.json(); if (L.cjkCount(j.text) >= 2) return { ok: true, ms: Date.now() - t0, sample: j.text }; }
    } catch { /* not up yet */ }
    await L.sleep(500);
  }
  return { ok: false, why: "app did not translate within 90 s (see app.log)" };
}
async function stopApp() {
  if (!app) return;
  try { process.kill(-app.pid, "SIGTERM"); } catch { /* gone */ }
  await L.sleep(1500);
  try { process.kill(-app.pid, "SIGKILL"); } catch { /* gone */ }
  await L.sleep(300);
  const busy = [];
  for (let k = 0; k < 4; k++) if (!(await L.portFree(appBase + k))) busy.push(appBase + k);
  add("cleanup: private app ports released", !busy.length, busy.join(","));
  for (const d of appDirs) fs.rmSync(d, { recursive: true, force: true });
}

// ---------- browser ----------
const udd = L.tmpDir("ft-e2e-prof-");
const extDir = L.tmpDir("ft-e2e-ext-");
L.exportExtension(extDir, null);
const DEAD_PORT = await L.freeBase(1);
L.patchForTest(extDir, DEAD_PORT); // LOCAL_SERVER is reassigned per scenario
const appP = startApp();
const browser = await L.launch(udd);
const { sw } = await L.install(browser, extDir, swLogs);
const page = await browser.newPage();
const pageLogs = [];
page.on("console", (m) => pageLogs.push(`[page] ${m.text()}`));

const BASE_SETTINGS = { openaiKey: "", localModel: "1.8b", linkEngine: "rules", senseEngine: "dict",
  prefetchEnrich: true, prefetchAudio: false, ttsEngine: "system", openaiTtsModel: "gpt-realtime-2.1-mini", debugMode: true, showWeak: true };
async function configure(settings, localServerPort) {
  await sw.evaluate(async (s, ls) => {
    await chrome.storage.local.set(s);
    LOCAL_SERVER = ls; // test patch: `var` in background.js
  }, { ...BASE_SETTINGS, ...settings }, `http://127.0.0.1:${localServerPort}`);
}

const PAGES = {
  wiki: { url: "https://en.wikipedia.org/wiki/Photosynthesis", sel: "#mw-content-text .mw-parser-output p" },
  example: { url: "https://example.com/", sel: "p" },
  local: { url: LOCAL_URL, sel: "p" },
};

/** Open page, select text with a real mouse drag, trigger via the dot or Alt+T, wait for pred on the card. */
async function openCard({ pageKey, via, idx = 0, words = 22, pred, timeout }) {
  const P = PAGES[pageKey];
  if (page.url() !== P.url) await page.goto(P.url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.bringToFront();
  await L.waitReady(page, 15000);
  await page.keyboard.press("Escape");
  const selected = await L.dragSelect(page, P.sel, idx, words);
  let t0 = Date.now();
  if (via === "dot") {
    if (!(await L.clickDot(page))) return { ok: false, ms: 0, card: {}, why: `dot not shown (${JSON.stringify(await L.dotState(page))})`, selected };
    t0 = Date.now();
  } else await L.altT(sw);
  return { ...(await L.waitCard(page, pred, timeout, t0)), selected };
}

// steps from content/SW arrive at the SW out of order (content forwards asynchronously): sort by timestamp
const traceOf = async (traceId) => {
  const t = (await sw.evaluate(async (id) => (await FTTrace.snapshot()).traces.find((t) => t.id === id), traceId)) || { steps: [] };
  return { ...t, steps: [...t.steps].sort((a, b) => a.at - b.at) };
};
const cardTraceId = () => page.evaluate(() => document.querySelector("fast-translate-root[data-ft-live]")?.shadowRoot?.querySelector(".tl summary")?.textContent.match(/t-[\w-]+/)?.[0] || "");
const settled = (c) => c.visible && c.spinners === 0;
const hasTr = (c) => c.visible && L.cjkCount(c.tr) >= 4;
const inViewport = (c) => !!c.rect && c.rect.top >= 7.5 && c.rect.bottom <= c.rect.vh - 7.5 && c.rect.left >= 7.5 && c.rect.right <= c.rect.vw - 7.5;
const rectStr = (c) => c.rect ? `top=${Math.round(c.rect.top)} bottom=${Math.round(c.rect.bottom)} vh=${c.rect.vh} left=${Math.round(c.rect.left)} right=${Math.round(c.rect.right)} vw=${c.rect.vw}` : "no card";
const weakInfo = () => page.evaluate(() => {
  const card = document.querySelector("fast-translate-root[data-ft-live]")?.shadowRoot?.querySelector(".card");
  const words = [...(card?.querySelectorAll(".wk") || [])].map((e) => e.innerText.split(" ")[0]);
  return { words, weakInLk: [...(card?.querySelectorAll(".lk") || [])].filter((e) => /弱读/.test(e.innerText)).length };
});
function inOrder(steps, expected) {
  let i = 0;
  for (const s of steps) if (i < expected.length && s === expected[i]) i++;
  return i === expected.length ? "" : `missing/out of order from "${expected[i]}"`;
}

try {
  // ===== 1. Standalone: app not running, local model selected, no key =====
  await configure({}, DEAD_PORT);
  for (const [pageKey, via, idx] of [["local", "dot", nextLocal()], ["wiki", "alt-t", 1]]) {
    const name = `standalone (no app, no key) ${pageKey} ${via}`;
    // last resort: Chrome built-in (the dot click / first click downloads its model), or a clear error if it is unavailable
    const r = await openCard({ pageKey, via, idx, pred: (c) => settled(c) && (!!c.err || /Chrome 內建$/.test(c.tr)), timeout: 30000 }).catch((e) => ({ ok: false, card: {}, why: e.message }));
    await shot(page, name);
    add(`${name}: Chrome built-in translation (tagged) or clear error, no spinner`, r.ok && (/Chrome 內建$/.test(r.card.tr) || /課堂逐字稿|App/.test(r.card.err)), r.why || summarize(r));
    add(`${name}: linked IPA still shown (dictionary)`, !!r.card.ipa, r.card.ipa?.slice(0, 60));
  }

  // ===== 2. Old app (404 on /api/ext/translate) =====
  const stubPort = await L.freeBase(1);
  const stub = await start404(stubPort);
  await configure({}, stubPort);
  {
    const r = await openCard({ pageKey: "local", via: "alt-t", idx: nextLocal(), pred: (c) => settled(c) && (!!c.err || /Chrome 內建$/.test(c.tr)), timeout: 15000 });
    await shot(page, "old app 404");
    const trace404 = (await traceOf(await cardTraceId())).steps.map((s) => s.error?.message || "").join(" ");
    add("old app (404): falls through to Chrome built-in (or errors saying the app is too old), IPA shown",
      r.ok && !!r.card.ipa && (/版本太旧/.test(r.card.err) || (/Chrome 內建$/.test(r.card.tr) && /版本太旧/.test(trace404))), summarize(r));
  }
  stub.close();

  // ===== 3. Watchdog diagnostics when the background never answers =====
  await sw.evaluate(() => { self.__e2eStart = startEnrich; startEnrich = () => new Promise(() => {}); });
  {
    const r = await openCard({ pageKey: "local", via: "alt-t", idx: nextLocal(), pred: (c) => c.visible && /〔诊断/.test(c.err), timeout: 19000 });
    await shot(page, "diagnostics");
    add("watchdog: card shows 〔诊断…〕 + 複製除錯報告, stops spinning", r.ok && r.card.spinners === 0 && /複製除錯報告/.test(r.card.text), summarize(r));
  }
  await sw.evaluate(() => { startEnrich = self.__e2eStart; });

  // ===== 4. Local model through the private app =====
  const appR = await appP;
  add("private lecture-transcriber app up + model warm", appR.ok, appR.ok ? `${appR.ms} ms, "${appR.sample}"` : appR.why, !!appR.skip);
  if (appR.ok) {
    await configure({}, appBase);
    const cases = [["wiki", "dot", 0], ["wiki", "alt-t", 2], ["example", "dot", 0, 10], ["example", "alt-t", 0, 16], ["local", "dot", nextLocal()], ["local", "alt-t", nextLocal()]];
    let checkedTrace = false;
    for (const [pageKey, via, idx, words] of cases) {
      const name = `local-1.8b ${pageKey} ${via}`;
      const r = await openCard({ pageKey, via, idx, words, pred: hasTr, timeout: 5000 }).catch((e) => ({ ok: false, card: {}, why: e.message }));
      const fin = r.ok ? await L.waitCard(page, settled, 15000) : r;
      await shot(page, name);
      const c = fin.card;
      add(`${name}: Chinese translation in card ≤5 s, tagged HY-MT 1.8B`, r.ok && /HY-MT 1\.8B/.test(r.card.tr), r.why || `${r.ms} ms "${(r.card.tr || "").slice(0, 30)}" selected="${(r.selected || "").slice(0, 40)}"`);
      add(`${name}: linked IPA + linking items, no standard IPA, no spinner ≤15 s`, fin.ok && !!c.ipa && !c.stdIpaShown && c.links > 0,
        `ipa=${!!c.ipa} std=${c.stdIpaShown} links=${c.links} spin=${c.spinners} err="${c.err || ""}"`);
      add(`${name}: card fully inside viewport`, inViewport(c), rectStr(c));
      const wk = await weakInfo();
      add(`${name}: weak forms on one line, each word once, ≤6 linking rows`, wk.weakInLk === 0 && new Set(wk.words).size === wk.words.length && c.links <= 6,
        `weak=[${wk.words.join(",")}] links=${c.links}`);
      if (r.ok && SIMPLIFIED_ONLY.test(r.card.tr)) console.log(`  note: possible Simplified-only chars in "${r.card.tr}"`);
      const id = await cardTraceId();
      const steps = (await traceOf(id)).steps.map((s) => s.step);
      // dot path: the card either joins the still-running prefetch job or gets its already-finished results from the cache
      if (via === "dot") add(`${name}: prefetch used by the card`, steps.includes("job reused") || steps.includes("tr cache hit"), `trace ${id}: ${steps.join(" → ")}`);
      if (!checkedTrace && r.ok && via === "alt-t") {
        checkedTrace = true;
        // "enrich sent" is logged right after postMessage, so the SW's "enrich start" may carry an earlier timestamp
        const miss = inOrder(steps, ["trigger", "port connected", "enrich start", "tr start", "tr done", "post tr", "recv section tr"]) || (steps.includes("enrich sent") ? "" : 'missing "enrich sent"');
        add("trace: expected steps in order", !miss, `${miss} | ${steps.join(" → ")}`);
      }
    }

    // ===== 5. Card placement: near top, near bottom, short viewport + long paragraph =====
    for (const [label, vh, sel, scroll] of [["selection near top", 760, "#p0", "top"], ["selection near bottom", 760, "#p13", "bottom"], ["short viewport 600px, long paragraph", 600, "#long", "bottom"]]) {
      await page.setViewport({ width: 1100, height: vh });
      await page.goto(LOCAL_URL, { waitUntil: "load" });
      await L.waitReady(page);
      await page.evaluate((sel, scroll) => {
        const el = document.querySelector(sel);
        if (scroll === "bottom") scrollBy(0, el.getBoundingClientRect().bottom - innerHeight + 20); else scrollTo(0, 0);
      }, sel, scroll);
      await L.sleep(200);
      const pts = await page.evaluate((sel) => {
        const r = document.createRange(); r.selectNodeContents(document.querySelector(sel));
        const rs = r.getClientRects(), a = rs[0], b = rs[rs.length - 1];
        return { a: { x: a.left + 2, y: a.top + a.height / 2 }, b: { x: b.right - 2, y: b.top + b.height / 2 } };
      }, sel);
      await page.mouse.move(pts.a.x, pts.a.y); await page.mouse.down(); await page.mouse.move(pts.b.x, pts.b.y, { steps: 10 }); await page.mouse.up();
      await L.altT(sw);
      const r = await L.waitCard(page, (c) => settled(c) && hasTr(c), 15000);
      await shot(page, `placement ${label}`);
      add(`placement ${label}: card fully inside viewport after all sections`, r.ok && inViewport(r.card), rectStr(r.card));
    }
    await page.setViewport({ width: 1100, height: 760 });

    // ===== 6. TTS engine matrix: every voice config must still show the translation =====
    const TTS = [
      ["realtime", { ttsEngine: "auto", openaiKey: "sk-e2e-fake", openaiTtsModel: "gpt-realtime-2.1-mini" }],
      ["openai mp3", { ttsEngine: "openai", openaiKey: "sk-e2e-fake", openaiTtsModel: "gpt-4o-mini-tts" }],
      ["system", { ttsEngine: "system" }],
    ];
    for (const [label, tts] of TTS) for (const prefetchAudio of [true, false]) {
      await configure({ ...tts, prefetchAudio }, appBase);
      const name = `tts ${label}, prefetchAudio ${prefetchAudio ? "on" : "off"}`;
      const r = await openCard({ pageKey: "local", via: prefetchAudio ? "dot" : "alt-t", idx: nextLocal(), words: 10 + (localIdx % 7), pred: (c) => hasTr(c) && settled(c), timeout: 8000 });
      if (!r.ok) await shot(page, name);
      add(`${name}: translation + IPA in card`, r.ok && !!r.card.ipa, r.why || summarize(r));
    }

    // ===== 7. An audioCache-style crash in audio prefetch must not block the card and must be traced =====
    await configure({ ttsEngine: "openai", openaiKey: "sk-e2e-fake", openaiTtsModel: "gpt-4o-mini-tts", prefetchAudio: true }, appBase);
    await sw.evaluate(() => { self.__e2eSynth = synth; synth = () => { throw new ReferenceError("e2e injected: audioCache is not defined"); }; });
    {
      const r = await openCard({ pageKey: "local", via: "alt-t", idx: nextLocal(), pred: (c) => hasTr(c) && settled(c), timeout: 8000 });
      await L.sleep(300);
      const t = await traceOf(await cardTraceId());
      const errStep = t.steps.find((s) => s.error && /prefetchAudio failed/.test(s.step));
      await shot(page, "injected synth crash");
      add("injected synth crash: card still shows translation", r.ok, summarize(r));
      add("injected synth crash: recorded as an error step in the trace", !!errStep, errStep ? errStep.error.message : t.steps.map((s) => s.step).join(" → "));
    }
    await sw.evaluate(() => { synth = self.__e2eSynth; });
  }

  // ===== 8. Real LLM (only with OPENAI_API_KEY in env) =====
  if (process.env.OPENAI_API_KEY) {
    await configure({ openaiKey: process.env.OPENAI_API_KEY, localModel: "off", linkEngine: "llm", senseEngine: "llm" }, DEAD_PORT);
    const r = await openCard({ pageKey: "local", via: "dot", idx: 11, pred: (c) => hasTr(c) && settled(c), timeout: 15000 });
    await shot(page, "llm");
    const meanings = (r.card.words || []).filter((w) => L.cjkCount(w) >= 1);
    add("LLM: translation in card", r.ok, summarize(r));
    add("LLM: vocabulary meanings in Chinese", meanings.length > 0, meanings.slice(0, 3).join(" | "));
    await configure({}, DEAD_PORT);
  } else add("LLM scenario", true, "OPENAI_API_KEY not set", true);
} catch (e) {
  add("suite ran without exception", false, e.stack.split("\n").slice(0, 4).join(" | "));
  await shot(page, "exception");
} finally {
  fs.writeFileSync(path.join(shotDir, "sw.log"), swLogs.join("\n"));
  fs.writeFileSync(path.join(shotDir, "page.log"), pageLogs.join("\n"));
  await browser.close().catch(() => {});
}

// ===== 9. Upgrade: old version used → files replaced in place → reload → card works in an ALREADY-OPEN tab =====
{
  const stubPort = await L.freeBase(1);
  const stub = await start404(stubPort);
  const before = results.length;
  for (const ref of (process.env.E2E_UPGRADE_REFS || "2e16b11").split(/\s+/).filter(Boolean))
    await runUpgrade({ ref, appPort: stubPort, pageUrl: LOCAL_URL, shotDir, results });
  for (const r of results.slice(before)) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name} — ${String(r.detail).slice(0, 200)}`);
  stub.close();
}

await stopApp();
staticSrv.close();
fs.rmSync(udd, { recursive: true, force: true });
fs.rmSync(extDir, { recursive: true, force: true });

// ===== report =====
const w = Math.min(90, Math.max(...results.map((r) => r.name.length)));
console.log("\n" + "=".repeat(w + 8));
for (const r of results) console.log(`${r.skip ? "SKIP" : r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(w)}${r.ok && !r.skip ? "" : "  " + String(r.detail || "").slice(0, 160)}`);
const failed = results.filter((r) => !r.ok && !r.skip).length;
console.log("=".repeat(w + 8));
console.log(`${results.filter((r) => r.ok && !r.skip).length} passed, ${failed} failed, ${results.filter((r) => r.skip).length} skipped in ${((Date.now() - T_START) / 1000).toFixed(1)} s`);
console.log(`Screenshots + logs: ${shotDir}`);
process.exit(failed ? 1 : 0);
