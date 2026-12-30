// Upgrade-path E2E: install an OLD version from git, use it, overwrite the same unpacked dir with the current code,
// reload the extension WITHOUT clearing data, then trigger the card in a fresh tab and in an already-open tab.
// Usage (standalone): node tests/e2e/upgrade.mjs [ref ...]     Exported runUpgrade() is used by run.mjs.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import * as L from "./lib.mjs";

const PAGE = `<!doctype html><meta charset=utf-8><title>ft upgrade</title><body style="font:18px/1.6 Georgia;margin:40px;max-width:800px">
<p id=p1>The committee decided to postpone the final decision until all of the evidence had been carefully examined by independent experts.</p>
<p id=p2>Researchers found that people who get enough sleep are better at remembering what they learned earlier in the day.</p>
<p id=p3>An old map of the harbor hangs above the fireplace, and every visitor asks about the ships drawn along its edges.</p></body>`;

export async function startStatic(html = PAGE) {
  const srv = http.createServer((q, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); r.end(html); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { srv, url: `http://127.0.0.1:${srv.address().port}/` };
}
/** Mimics an OLD lecture-transcriber app: everything (including /api/ext/translate) is 404. */
export async function start404(port) {
  const srv = http.createServer((q, r) => { r.writeHead(404, { "content-type": "application/json" }); r.end('{"error":"not found"}'); });
  await new Promise((r) => srv.listen(port, "127.0.0.1", r));
  return srv;
}

export async function runUpgrade({ ref, appPort, pageUrl, shotDir, results, log = console.log }) {
  const tag = `upgrade ${ref}→HEAD`;
  const logs = [];
  const udd = L.tmpDir("ft-e2e-prof-");
  const ext = L.tmpDir("ft-e2e-ext-");
  const browser = await L.launch(udd);
  let step = "start";
  const add = (name, ok, detail) => results.push({ name: `${tag}: ${name}`, ok, detail });
  try {
    // 1. old version, used like a real user would
    step = "L.exportExtension(ext, ref);"; L.exportExtension(ext, ref);
    L.patchForTest(ext, appPort);
    const { id, sw: oldSw } = await L.install(browser, ext, logs);
    step = "const opt = await"; const opt = await browser.newPage();
    await opt.goto(`chrome-extension://${id}/options.html`, { waitUntil: "load" });
    await opt.evaluate(() => chrome.storage.local.set({ provider: "openai", openaiKey: "sk-test-fake-key-0000", trEngine: "local-7b", anthropicKey: "sk-ant-old", googleKey: "AIza-old" }));
    await opt.close();
    const page = await browser.newPage();
    step = "await page.goto(pageUrl"; await page.goto(pageUrl, { waitUntil: "load" });
    await L.waitReady(page).catch(() => {});
    await page.bringToFront();
    await L.dragSelect(page, "p", 0, 12);
    await L.sleep(600);
    await L.altT(oldSw).catch(() => {});
    await L.sleep(4000); // let it hit the network, IndexedDB, offscreen
    await page.screenshot({ path: path.join(shotDir, `${ref}-old.png`) });
    const oldVer = await oldSw.evaluate(() => chrome.runtime.getManifest().version);

    // 2. replace files in the SAME dir and reload (like chrome://extensions ⟳), data kept
    step = "L.exportExtension(ext, null);"; L.exportExtension(ext, null);
    L.patchForTest(ext, appPort);
    const oldTarget = oldSw.target;
    // Load-unpacked of the same path = chrome://extensions ⟳ (in-place update, storage/IndexedDB kept).
    // (chrome.runtime.reload() unloads CDP-installed extensions, so it can't be used here.)
    await browser.installExtension(ext);
    step = "const sw = await L.attachSw"; const sw = await L.attachSw(browser, id, logs, 15000, oldTarget);
    await L.sleep(1500);
    const newVer = await sw.evaluate(() => chrome.runtime.getManifest().version);
    const keyKept = (await sw.evaluate(() => chrome.storage.local.get("openaiKey"))).openaiKey === "sk-test-fake-key-0000";
    add("reloaded in place, settings kept", (newVer !== oldVer || ref === "HEAD") && keyKept, `${oldVer} → ${newVer}, key kept=${keyKept}`);
    // 0.9.0 migration: trEngine local-7b → localModel 7b; Claude / Google settings deleted
    const st = await sw.evaluate(() => chrome.storage.local.get(null));
    const gone = ["provider", "trEngine", "anthropicKey", "googleKey"].filter((k) => k in st);
    add("settings migrated (local-7b → 7b, removed providers deleted)", st.localModel === "7b" && !gone.length, `localModel=${st.localModel} left=[${gone}]`);

    // 3a. already-open tab, no refresh
    await page.bringToFront();
    step = "let sel = await"; let sel = await L.dragSelect(page, "p", 1, 12);
    let t0 = Date.now();
    const dotOk = await L.clickDot(page);
    let r = dotOk ? await L.waitCard(page, (c) => c.visible && c.spinners === 0, 17000, t0) : { ok: false, card: {}, ms: 0 };
    await page.screenshot({ path: path.join(shotDir, `${ref}-open-tab.png`) });
    add("already-open tab: dot shown", dotOk, `sel ${sel.length} chars; ${JSON.stringify(await L.dotState(page))}`);
    add("already-open tab: card finished (no spinner) with IPA", r.ok && !!r.card.ipa, summarize(r));

    // 3b. fresh tab
    step = "const p2 ="; const p2 = await browser.newPage();
    await p2.goto(pageUrl, { waitUntil: "load" });
    await L.waitReady(p2);
    await p2.bringToFront();
    sel = await L.dragSelect(p2, "p", 2, 12);
    t0 = Date.now();
    await L.altT(sw);
    r = await L.waitCard(p2, (c) => c.visible && c.spinners === 0, 17000, t0);
    await p2.screenshot({ path: path.join(shotDir, `${ref}-fresh-tab.png`) });
    const c = r.card;
    add("fresh tab: IPA (dictionary) within 17 s", r.ok && !!c.ipa, summarize(r));
    add("fresh tab: translation or clear error, no 〔诊断〕 timeout", r.ok && (L.cjkCount(c.tr) >= 4 || /課堂逐字稿|App|API|Key|Chrome/i.test(c.err) || /正在下載 Chrome 翻譯模型/.test(c.text || "")) && !/超时/.test(c.err), `tr=${c.tr} err=${c.err}`);
  } catch (e) {
    add("ran without exception", false, step + ": " + e.stack.split("\n").slice(0, 3).join(" | "));
  } finally {
    fs.writeFileSync(path.join(shotDir, `${ref}-logs.txt`), logs.join("\n"));
    await browser.close().catch(() => {});
    fs.rmSync(udd, { recursive: true, force: true });
    fs.rmSync(ext, { recursive: true, force: true });
  }
}

export const summarize = (r) => `${r.ms} ms; tr="${(r.card.tr || "").slice(0, 40)}" err="${(r.card.err || "").slice(0, 160)}" ipa=${!!r.card.ipa} links=${r.card.links} spin=${r.card.spinners} cards=${r.card.cards}`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const refs = process.argv.slice(2).length ? process.argv.slice(2) : ["a995454", "4fdf09a", "92f2981", "2e16b11"];
  const shotDir = L.tmpDir("ft-e2e-shots-");
  const port = await L.freeBase(1);
  const stub = await start404(port);
  const { srv, url } = await startStatic();
  const results = [];
  for (const ref of refs) await runUpgrade({ ref, appPort: port, pageUrl: url, shotDir, results });
  stub.close(); srv.close();
  for (const r of results) console.log(r.ok ? "PASS" : "FAIL", r.name, "—", r.detail);
  console.log("screenshots/logs:", shotDir);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
