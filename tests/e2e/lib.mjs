// E2E helpers for the FastTranslate extension (puppeteer-core + Chrome stable).
// The test copy of the extension is patched (never the source):
//  - card shadow root "closed" -> "open" so tests can read the card
//  - <html data-ft-ready> set when the content script starts
//  - LOCAL_SERVER is a `var` pointing at the test app port (tests can reassign it from the service worker)
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { execFileSync } from "node:child_process";

export const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const cjkCount = (s) => (String(s).match(/[\u4e00-\u9fff]/g) || []).length;

export function tmpDir(prefix) { return fs.mkdtempSync(path.join(process.env.E2E_TMP || os.tmpdir(), prefix)); }

export function portFree(port) {
  return new Promise((res) => {
    const s = net.createServer().once("error", () => res(false)).once("listening", () => s.close(() => res(true)));
    s.listen(port, "127.0.0.1");
  });
}
export async function freeBase(n = 4) {
  for (let i = 0; i < 200; i++) {
    const base = 20000 + Math.floor(Math.random() * 20000);
    let ok = true;
    for (let k = 0; k < n; k++) if (!(await portFree(base + k))) { ok = false; break; }
    if (ok) return base;
  }
  throw new Error("no free port range");
}

/** Patch an unpacked extension dir in place for testing (works for old and new versions; missing hooks are skipped). */
export function patchForTest(dir, appPort) {
  const edit = (f, fn) => { const p = path.join(dir, f); if (fs.existsSync(p)) fs.writeFileSync(p, fn(fs.readFileSync(p, "utf8"))); };
  edit("content.js", (s) => s.replace(/attachShadow\(\{ mode: "closed" \}\)/, 'attachShadow({ mode: "open" })')
    .replace(/(\(\(\) => \{\n)/, '$1  document.documentElement.setAttribute("data-ft-ready", chrome.runtime.getManifest().version);\n'));
  edit("background.js", (s) => s.replace(/const LOCAL_SERVER = "http:\/\/127\.0\.0\.1:5317"/, `var LOCAL_SERVER = "http://127.0.0.1:${appPort}"`)
    .replaceAll("127.0.0.1:5317", `127.0.0.1:${appPort}`));
  for (const f of ["bg/llm.js", "bg/translate.js"]) edit(f, (s) => s.replace(/const LOCAL_SERVER = "http:\/\/127\.0\.0\.1:5317"/, `var LOCAL_SERVER = "http://127.0.0.1:${appPort}"`)
    .replaceAll("127.0.0.1:5317", `127.0.0.1:${appPort}`));
  edit("manifest.json", (s) => s.replaceAll("127.0.0.1:5317", `127.0.0.1:${appPort}`));
}

/** Copy extension/ from the working tree (ref=null) or a git ref into dest (replacing its contents, same dir). */
export function exportExtension(dest, ref = null) {
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(dest)) fs.rmSync(path.join(dest, f), { recursive: true, force: true });
  if (!ref) { fs.cpSync(path.join(REPO, "extension"), dest, { recursive: true }); return; }
  const tar = execFileSync("git", ["-C", REPO, "archive", ref, "extension"], { maxBuffer: 1 << 30 });
  execFileSync("tar", ["-x", "--strip-components=1", "-C", dest], { input: tar });
}

export async function launch(userDataDir) {
  return puppeteer.launch({
    // new headless (supports extensions) so test runs never pop up windows; E2E_HEADFUL=1 only for manual debugging
    executablePath: CHROME, headless: !process.env.E2E_HEADFUL, pipe: true, enableExtensions: true, userDataDir,
    // CI (GitHub's Ubuntu 24.04 runners) blocks the user namespaces Chrome's sandbox needs
    args: ["--no-first-run", "--no-default-browser-check", "--window-size=1100,850", ...(process.env.CI ? ["--no-sandbox"] : [])],
    defaultViewport: { width: 1100, height: 760 },
  });
}

/** Attach to the extension's service worker; collects its console into logs[]. */
export async function attachSw(browser, extId, logs, timeout = 15000, notTarget = null) {
  const t = await browser.waitForTarget((t) => t !== notTarget && t.type() === "service_worker" && t.url().startsWith(`chrome-extension://${extId}/`), { timeout });
  const sw = await t.worker();
  sw.on("console", (m) => logs.push(`[sw] ${m.text()}`));
  sw.target = t;
  return sw;
}

export async function install(browser, dir, logs) {
  const r = await browser.installExtension(dir);
  const id = typeof r === "string" ? r : r.id;
  const sw = await attachSw(browser, id, logs);
  return { id, sw };
}

export async function waitReady(page, timeout = 10000) {
  await page.waitForSelector("html[data-ft-ready]", { timeout });
}

/** Real mouse drag-select of ~nWords words of the idx-th matching element. Returns the selected text. */
export async function dragSelect(page, sel, idx = 0, nWords = 24) {
  const pts = await page.evaluate((sel, idx, nWords) => {
    const el = [...document.querySelectorAll(sel)].filter((e) => e.innerText.trim().split(/\s+/).length >= 8)[idx];
    if (!el) return null;
    getSelection().removeAllRanges(); // mousedown inside an old selection would start a text drag instead
    el.scrollIntoView({ block: "center" });
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const inLink = (n) => n.parentElement.closest("a,sup");
    const startNode = nodes.find((n) => !inLink(n) && /[A-Za-z]{2}/.test(n.textContent));
    const si = startNode.textContent.search(/[A-Za-z]/);
    let count = 0, endNode = null, ei = 0, done = false;
    for (const n of nodes.slice(nodes.indexOf(startNode))) {
      const re = /[A-Za-z]+/g; re.lastIndex = n === startNode ? si : 0; let m;
      while ((m = re.exec(n.textContent))) {
        count++;
        if (!inLink(n)) { endNode = n; ei = m.index + m[0].length; if (count >= nWords) { done = true; break; } }
      }
      if (done) break;
    }
    const pt = (node, off, end) => {
      const r = document.createRange(); r.setStart(node, end ? off - 1 : off); r.setEnd(node, end ? off : off + 1);
      const b = r.getBoundingClientRect(); return { x: end ? b.right - 1 : b.left + 1, y: b.top + b.height / 2 };
    };
    return { a: pt(startNode, si, false), b: pt(endNode, ei, true) };
  }, sel, idx, nWords);
  if (!pts) throw new Error(`no element ${sel}[${idx}]`);
  await page.mouse.move(pts.a.x, pts.a.y);
  await page.mouse.down();
  await page.mouse.move((pts.a.x + pts.b.x) / 2, (pts.a.y + pts.b.y) / 2, { steps: 6 });
  await page.mouse.move(pts.b.x, pts.b.y, { steps: 6 });
  await page.mouse.up();
  return page.evaluate(() => getSelection().toString());
}

export async function dotState(page) {
  return page.evaluate(() => {
    const hosts = [...document.querySelectorAll("fast-translate-root")];
    const d = hosts.map((h) => h.shadowRoot?.querySelector(".dot")).find((d) => d && !d.hidden) || hosts[0]?.shadowRoot?.querySelector(".dot");
    if (!d) return { exists: false, hosts: hosts.length };
    const r = d.getBoundingClientRect();
    return { exists: true, hidden: d.hidden, x: r.x + r.width / 2, y: r.y + r.height / 2, hosts: hosts.length };
  });
}

/** Snapshot of the card as the user sees it. */
export async function readCard(page) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll("fast-translate-root")].map((h) => h.shadowRoot?.querySelector(".card")).filter((c) => c && !c.hidden);
    const card = cards[0];
    if (!card) return { visible: false };
    const q = (s) => card.querySelector(s);
    return {
      visible: true, cards: cards.length,
      tr: q(".tr")?.innerText.trim() || "",
      err: q(".err")?.innerText.trim() || "",
      // 整段音标：0.6.0 起只显示连读；旧版有「标准」与「连读」两行
      ipa: [...card.querySelectorAll(".src ~ .ipa, .ipa.linked")].map((e) => e.innerText).find((t) => /^(连读|連讀)/.test(t)) || "",
      stdIpaShown: [...card.querySelectorAll(".ipa")].some((e) => /^(标准|標準)/.test(e.innerText)),
      rect: (() => { const r = card.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vh: innerHeight, vw: innerWidth }; })(),
      // visible linking rows: inside the (open) collapsible 连音 section, excluding the 「显示全部」 overflow list
      links: [...card.querySelectorAll(".lk")].filter((e) => !e.closest("details.senses") && (e.closest("details.sec")?.open ?? true)).length,
      vocabOpen: q("details.vocab")?.open ?? null,
      words: [...card.querySelectorAll(".sec .w")].map((e) => e.textContent.replace(/\s+/g, " ").trim()),
      spinners: card.querySelectorAll(".ph, .spin").length,
      text: card.innerText,
    };
  });
}

export async function waitCard(page, pred, timeout, t0 = Date.now()) {
  let card = { visible: false };
  while (Date.now() - t0 < timeout) {
    card = await readCard(page).catch(() => ({ visible: false }));
    if (pred(card)) return { card, ms: Date.now() - t0, ok: true };
    await sleep(150);
  }
  return { card, ms: Date.now() - t0, ok: false };
}

/** The Alt+T path: exactly what chrome.commands.onCommand("translate-selection") does for the active tab. */
export async function altT(sw) {
  return sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await chrome.tabs.sendMessage(tab.id, { type: "ft-trigger" });
    return tab.id;
  });
}

/** Wait for the selection dot, wait past the prefetch delay, then click it. */
export async function clickDot(page, timeout = 3000) {
  const t0 = Date.now();
  let d;
  while (Date.now() - t0 < timeout) {
    d = await dotState(page);
    if (d.exists && !d.hidden) break;
    await sleep(100);
  }
  if (!d?.exists || d.hidden) return false;
  await sleep(500); // > PREFETCH_DELAY_MS so the prefetch fires
  await page.mouse.click(d.x, d.y);
  return true;
}
