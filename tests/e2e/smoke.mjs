import http from "node:http";
import fs from "node:fs";
import * as L from "./lib.mjs";

const T0 = Date.now();
const TEXT =
  "When the old lighthouse keeper finally retired, the villagers gathered at the harbor to thank him.";
const page$ = `<!doctype html><meta charset=utf-8><body style="font:18px Georgia;margin:40px"><p>${TEXT}</p></body>`;
const MULTI = [
  "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。",
  "El niño fue a la escuela por la mañana y no volvió hasta la noche.",
  "The villagers gathered at the harbor to thank him.",
  "這是一段已經是中文的句子，不用翻譯。",
];
const multi$ = `<!doctype html><meta charset=utf-8><body>${MULTI.map((t) => `<p>${t}</p>`).join("")}</body>`;
const seenLangs = [];
const customSeen = [];
const hits = { v1: 0, legacy: 0 };
let v1Off = false;
const ZH = "當老燈塔看守人終於退休時，村民們聚集在港口感謝他。";
const json = (r, code, o) => {
  r.writeHead(code, { "content-type": "application/json" });
  r.end(JSON.stringify(o));
};
let pdfBytes = null;
const PDF_HTML = `<!doctype html><meta charset=utf-8><body style="font:12px Georgia;margin:60px"><h1 style="font-size:30px">Lighthouse Report</h1><p>${TEXT}</p><p>The harbor was quiet for the rest of the evening, and nobody wanted to leave.</p></body>`;
const srv = http.createServer((q, r) => {
  if (q.url === "/v1/models") {
    r.writeHead(200, { "content-type": "application/json" });
    r.end(JSON.stringify({ data: [{ id: "stub-qwen" }] }));
    return;
  }
  if (q.url === "/v1/chat/completions") {
    let b = "";
    q.on("data", (c) => (b += c));
    q.on("end", () => {
      let j = {};
      try {
        j = JSON.parse(b);
      } catch {}
      if (j.model === "stub-qwen") {
        customSeen.push(j);
        return json(r, 200, {
          choices: [{ message: { content: "当老灯塔看守人终于退休时，村民们聚集在港口。" } }],
        });
      }
      if (v1Off) return json(r, 404, { error: { message: "not found" } });
      hits.v1++;
      if (j.warm) return json(r, 200, { ok: true });
      const text = j.messages?.filter((m) => m.role === "user").at(-1)?.content;
      if (text) seenLangs.push(j.source_lang || "en");
      json(r, 200, { choices: [{ message: { role: "assistant", content: ZH } }] });
    });
    return;
  }
  if (q.url === "/api/ext/translate") {
    let b = "";
    q.on("data", (c) => (b += c));
    q.on("end", () => {
      hits.legacy++;
      try {
        const j = JSON.parse(b);
        if (j.text) seenLangs.push(j.lang || "en");
      } catch {}
      json(r, 200, { text: ZH });
    });
    return;
  }
  if (q.url === "/doc.pdf" && pdfBytes) {
    r.writeHead(200, { "content-type": "application/pdf" });
    return r.end(pdfBytes);
  }
  r.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  r.end(q.url.startsWith("/multi") ? multi$ : page$);
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const port = srv.address().port;

const udd = L.tmpDir("ft-smoke-prof-"),
  ext = L.tmpDir("ft-smoke-ext-");
L.exportExtension(ext, null);
L.patchForTest(ext, port);
const browser = await L.launch(udd);
let ok = false,
  detail = "";
try {
  const { sw, id: extId } = await L.install(browser, ext, []);
  await sw.evaluate(() =>
    chrome.storage.local.set({
      localModel: "1.8b",
      linkEngine: "rules",
      senseEngine: "dict",
      openaiKey: "",
      prefetchAudio: false,
      ttsEngine: "system",
    }),
  );
  const page = await browser.newPage();
  if (process.env.SMOKE_WAIT_DL)
    page.on("console", (m) => /ft:/.test(m.text()) && console.log("[page]", m.text().slice(0, 200)));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
  await L.waitReady(page, 5000);
  await L.dragSelect(page, "p", 0, 30);
  if (!(await L.clickDot(page, 3000))) throw new Error("selection dot not shown");
  const r = await L.waitCard(
    page,
    (c) => c.visible && c.spinners === 0 && L.cjkCount(c.tr) >= 4 && !!c.ipa,
    8000,
  );
  const c = r.card;
  const tagOk = /HY-MT 1\.8B$/.test(c.tr);
  const btn = () =>
    page.evaluate(
      () =>
        document.querySelector("fast-translate-root[data-ft-live]").shadowRoot.querySelector(".pause")
          ?.textContent || "",
    );
  const clickBtn = () =>
    page.evaluate(() =>
      document.querySelector("fast-translate-root[data-ft-live]").shadowRoot.querySelector(".pause").click(),
    );
  const b0 = await btn();
  await clickBtn();
  const b1 = await btn();
  await clickBtn();
  const b2 = await btn();
  const pauseOk = b0 === "⏸" && b1 === "▶" && b2 === "⏸";
  const R = 'document.querySelector("fast-translate-root[data-ft-live]").shadowRoot';
  const open0 = await page.evaluate(
    `[${R}.querySelector("details.link")?.open, ${R}.querySelector("details.vocab")?.open]`,
  );
  await page.evaluate(`${R}.querySelector("details.vocab summary").click()`);
  await page.waitForFunction(`!${R}.querySelector("details.vocab").open`, { timeout: 2000 });
  await page.evaluate(`${R}.querySelector("details.link summary").click()`);
  await page.waitForFunction(`/▸/.test(${R}.querySelector("details.link summary").textContent)`, {
    timeout: 2000,
  });
  const saved = await sw.evaluate(async () => {
    const g = () => chrome.storage.local.get(["vocabOpen", "linkOpen"]);
    for (let i = 0; i < 20; i++) {
      const x = await g();
      if (x.vocabOpen === false && x.linkOpen === false) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const x = await g();
    return `${x.linkOpen},${x.vocabOpen}`;
  });
  const vocabOk = open0.join() === "true,true" && /生词（\d+）/.test(c.text) && saved === "false,false";
  const v0 = open0.join();
  seenLangs.length = 0;
  await page.goto(`http://127.0.0.1:${port}/multi`, { waitUntil: "domcontentloaded" });
  const toggle = () =>
    sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await self.toggleBilingualPage(tab);
    });
  const toasts = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("[data-ft-toast]")].map((t) => t.textContent).join(" | "),
    );
  await page.waitForSelector("fast-translate-fab", { timeout: 3000 });
  const clickFab = async () => {
    const b = await page.$eval("fast-translate-fab", (h) => {
      const r = h.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    await page.mouse.click(b[0], b[1]);
  };
  await clickFab();
  await page
    .waitForFunction(() => document.querySelectorAll(".ft-bi:not(.ft-wait)").length >= 3, { timeout: 4000 })
    .catch(() => {});
  const toastUp = await toasts();
  const bi = await page.evaluate(() =>
    [...document.querySelectorAll("p")].map((p) => !!p.querySelector(".ft-bi:not(.ft-wait)")),
  );
  const langs = [...seenLangs].sort().join(",");
  await clickFab();
  const fabOff = await page
    .waitForFunction(() => !document.querySelector(".ft-bi"), { timeout: 2000 })
    .then(
      () => true,
      () => false,
    );
  const multiOk =
    fabOff &&
    bi.join() === "true,true,true,false" &&
    langs === "en,es,ja" &&
    /翻譯對照：使用本地 HY-MT 1\.8B/.test(toastUp);
  const deadPort = await L.freeBase(1);
  await sw.evaluate((u) => {
    LOCAL_SERVER = u;
    resetTranslateCache();
  }, `http://127.0.0.1:${deadPort}`);
  await page.goto(`http://127.0.0.1:${port}/multi?down`, { waitUntil: "domcontentloaded" });
  const tDown = Date.now();
  await toggle();
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll("[data-ft-toast]")].some((t) =>
          /Chrome 內建|沒有可用的翻譯引擎|Chrome 內建翻譯模型/.test(t.textContent),
        ),
      { timeout: 4000 },
    )
    .catch(() => {});
  const toastDown = await toasts(),
    downMs = Date.now() - tDown;
  if (process.env.SMOKE_WAIT_DL) {
    await L.sleep(+process.env.SMOKE_WAIT_DL);
    console.log(
      "after wait:",
      JSON.stringify(
        await page.evaluate(() => ({
          url: location.href,
          notes: [...document.documentElement.children]
            .filter((d) => d.tagName === "DIV")
            .map((d) => d.textContent),
          bi: [...document.querySelectorAll("p")].map((p) => p.innerText),
        })),
      ),
    );
  }
  const downBuiltin = /翻譯對照：使用Chrome 內建翻譯/.test(toastDown);
  const downOk =
    (downBuiltin || /沒有可用的翻譯引擎|正在下載 Chrome|點一下網頁/.test(toastDown)) &&
    !/下載失敗/.test(toastDown) &&
    downMs < 3000;
  await sw.evaluate((u) => {
    LOCAL_SERVER = u;
    resetTranslateCache();
  }, `http://127.0.0.1:${port}`);
  const pop = await browser.newPage();
  await pop.setViewport({ width: 460, height: 600 });
  await pop.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "load" });
  await pop.type("#src", TEXT.slice(0, 60));
  await pop.click("#go");
  const pr = await L.waitCard(
    pop,
    (x) => x.visible && x.spinners === 0 && L.cjkCount(x.tr) >= 4 && !!x.ipa,
    8000,
  );
  const optPage = await browser.newPage();
  const optErrors = [];
  optPage.on("pageerror", (e) => optErrors.push(e.message));
  await optPage.goto(`chrome-extension://${extId}/options.html`, { waitUntil: "load" });
  const optStatus = await optPage
    .waitForFunction(
      () => /目前的翻譯順序/.test(document.getElementById("engineStatus")?.textContent || ""),
      {
        timeout: 5000,
      },
    )
    .then(() => optPage.$eval("#engineStatus", (e) => e.innerHTML))
    .catch(() => "");
  if (process.env.SMOKE_OPT_HTML) fs.writeFileSync(process.env.SMOKE_OPT_HTML, optStatus);
  await optPage.close();
  const optOk =
    !optErrors.length &&
    /本地 App：連線中/.test(optStatus) &&
    /目前的翻譯順序：/.test(optStatus.replace(/<[^>]+>/g, ""));
  const pdfPage = await browser.newPage();
  await pdfPage.setContent(PDF_HTML);
  pdfBytes = Buffer.from(await pdfPage.pdf({ format: "A4" }));
  await pdfPage.goto(
    `chrome-extension://${extId}/pdf.html?file=${encodeURIComponent(`http://127.0.0.1:${port}/doc.pdf`)}`,
  );
  const pdfView = await pdfPage
    .waitForFunction(() => document.querySelectorAll(".zh:not(.wait)").length >= 2, { timeout: 8000 })
    .then(() =>
      pdfPage.evaluate(() => ({
        h: [...document.querySelectorAll("h2,h3")].map((e) => e.tagName + ":" + e.textContent),
        en: [...document.querySelectorAll("p.en")].map((e) => e.textContent.slice(0, 20)),
        zh: [...document.querySelectorAll(".zh")].map((e) => e.textContent.slice(0, 6)),
      })),
    )
    .catch(async (e) => ({ error: e.message, html: (await pdfPage.content()).slice(0, 300) }));
  await pdfPage.close();
  const pdfOk =
    pdfView.h?.[0] === "H2:Lighthouse Report" &&
    pdfView.en?.length === 2 &&
    pdfView.zh?.every((z) => /燈塔|當老/.test(z));
  const inSlot = await pop.evaluate(() => !!document.querySelector("#ft-card-slot fast-translate-root"));
  const popupOk = pr.ok && inSlot;
  if (!popupOk)
    console.log(
      "POPUP TRACE",
      JSON.stringify(await sw.evaluate(async () => (await FTTrace.snapshot()).traces.slice(0, 2))),
    );
  const v1Ok = hits.v1 > 0 && hits.legacy === 0;
  v1Off = true;
  await sw.evaluate((u) => {
    LOCAL_SERVER = u;
    resetTranslateCache();
  }, `http://localhost:${port}`);
  await pop.reload({ waitUntil: "load" });
  await pop.type("#src", TEXT.slice(10, 70));
  await pop.click("#go");
  const fr = await L.waitCard(pop, (x) => x.visible && x.spinners === 0, 8000);
  const remembered = await sw.evaluate(() => appV1());
  const fallbackOk = fr.ok && hits.legacy === 0 && !/HY-MT/.test(fr.card.tr || "") && remembered === false;
  v1Off = false;
  await sw.evaluate((u) => {
    LOCAL_SERVER = u;
    resetTranslateCache();
  }, `http://127.0.0.1:${deadPort}`);
  await sw.evaluate(
    (b) =>
      chrome.storage.local.set({ customBaseUrl: b, customModel: "stub-qwen", customKey: "", openaiKey: "" }),
    `http://127.0.0.1:${port}/v1/`,
  );
  await pop.reload({ waitUntil: "load" });
  await pop.type("#src", TEXT.slice(0, 50));
  await pop.click("#go");
  const cr = await L.waitCard(
    pop,
    (x) => x.visible && x.spinners === 0 && /stub-qwen$/.test(x.tr || ""),
    6000,
  );
  const cBody = customSeen.find((b) => b.model === "stub-qwen") || {};
  const customOk =
    cr.ok &&
    /燈塔/.test(cr.card.tr) &&
    cBody.messages?.[0]?.role === "system" &&
    !("reasoning_effort" in cBody) &&
    !("response_format" in cBody);
  ok =
    r.ok &&
    !/超时/.test(c.err) &&
    tagOk &&
    pauseOk &&
    vocabOk &&
    multiOk &&
    downOk &&
    popupOk &&
    pdfOk &&
    optOk &&
    customOk &&
    v1Ok &&
    fallbackOk;
  const customDetail = customOk
    ? "ok"
    : "FAIL " + JSON.stringify(cr.card).slice(0, 200) + " body=" + JSON.stringify(cBody).slice(0, 200);
  detail = `app /v1=${v1Ok ? "ok" : "FAIL"} (v1 ${hits.v1}, legacy ${hits.legacy}) old-app404 (no legacy)=${fallbackOk ? "ok" : "FAIL " + JSON.stringify(fr.card).slice(0, 150)} | custom=${customDetail} | options=${optOk ? "ok" : "FAIL " + optErrors.join(";") + optStatus.replace(/<[^>]+>/g, " ").slice(0, 200)} | pdf=${pdfOk ? "ok" : "FAIL " + JSON.stringify(pdfView)} | popup=${popupOk ? "ok" : "FAIL " + JSON.stringify(pr.card).slice(0, 400)} inSlot=${inSlot} | fab on/off=${multiOk ? "ok" : "?"} bilingual ja/es/en/zh=${bi.map(Number).join("")} langs=${langs} toast="${toastUp}" | app down: ${downBuiltin ? "Chrome built-in" : "clear error"} in ${downMs} ms ("${toastDown}") | ${r.ms} ms tr="${(c.tr || "").slice(0, 40)}" ipa=${!!c.ipa} err="${c.err || ""}" pause=${b0}${b1}${b2} open link,vocab=${v0} after toggle=${saved}`;
} catch (e) {
  detail = e.message;
}
await browser.close().catch(() => {});
srv.close();
fs.rmSync(udd, { recursive: true, force: true });
fs.rmSync(ext, { recursive: true, force: true });
console.log(
  `${ok ? "PASS" : "FAIL"} smoke: card shows Chinese translation + linked IPA, no timeout — ${detail} (${((Date.now() - T0) / 1000).toFixed(1)} s)`,
);
process.exit(ok ? 0 : 1);
