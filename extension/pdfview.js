import * as pdfjs from "./lib/pdfjs/pdf.min.mjs";
pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("lib/pdfjs/pdf.worker.min.mjs");

const $ = (id) => document.getElementById(id);
const BATCH_SIZE = 12;
const doc = $("doc");
let total = 0,
  done = 0,
  failed = 0,
  srcName = "document";

function prog() {
  $("prog").textContent = total
    ? done < total
      ? `翻译中 ${done} / ${total} 段…`
      : failed
        ? `完成，${failed} 段翻译失败`
        : `完成，共 ${total} 段`
    : "";
  $("save").disabled = !total || done < total;
}

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1] || 10;
}

function pageParagraphs(items, bodySize, bodyFont = null) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (!it.str) {
      if (it.hasEOL && cur) cur.eol = true;
      continue;
    }
    const x = it.transform[4],
      y = it.transform[5],
      h = Math.abs(it.transform[3]) || it.height || bodySize;
    const gap = cur ? x - cur.xEnd : 0;
    if (cur && !cur.eol && Math.abs(y - cur.y) < h * 0.5 && gap > -h && gap < h * 4) {
      cur.text += (gap > h * 0.15 && !/[\s-]$/.test(cur.text) && !/^\s/.test(it.str) ? " " : "") + it.str;
      cur.xEnd = x + it.width;
      cur.chars[it.fontName] = (cur.chars[it.fontName] || 0) + it.str.length;
    } else {
      cur = { text: it.str, x, y, xEnd: x + it.width, h, chars: { [it.fontName]: it.str.length } };
      lines.push(cur);
    }
    if (it.hasEOL) cur.eol = true;
  }
  const paras = [];
  let p = null,
    prev = null;
  for (const l of lines) {
    l.text = l.text.replace(/\s+/g, " ").trim();
    if (!l.text) continue;
    l.font = Object.entries(l.chars).sort((a, b) => b[1] - a[1])[0][0];
    let brk = !p;
    if (p && prev) {
      const dy = prev.y - l.y;
      const sizeChange = Math.abs(l.h - prev.h) > Math.max(1, prev.h * 0.18);
      const fontChange = l.font !== prev.font && (l.font === bodyFont || prev.font === bodyFont);
      const ended = /[.?!:"”)]$/.test(prev.text);
      const colJump = dy < -prev.h;
      const bigGap = dy > prev.h * 1.75;
      const shortEnd = ended && prev.xEnd < p.maxX - prev.h * 3;
      const indent = l.x > p.minX + prev.h * 0.8 && Math.abs(dy) < prev.h * 2;
      brk =
        sizeChange ||
        fontChange ||
        bigGap ||
        (colJump ? ended || /^\d{1,4}$/.test(l.text) : shortEnd || indent);
    }
    if (brk) {
      p = { lines: [], h: l.h, font: l.font, minX: l.x, maxX: l.xEnd };
      paras.push(p);
    } else if (prev && prev.y - l.y < -prev.h) {
      p.minX = l.x;
      p.maxX = l.xEnd;
    }
    p.lines.push(l.text);
    p.minX = Math.min(p.minX, l.x);
    p.maxX = Math.max(p.maxX, l.xEnd);
    prev = l;
  }
  return paras
    .map((q) => {
      let text = "";
      for (const t of q.lines)
        text = !text
          ? t
          : /[A-Za-z]-$/.test(text)
            ? (/^[a-z]/.test(t) ? text.slice(0, -1) : text) + t
            : text + " " + t;
      const short = q.lines.length <= 2 && text.length < 120 && !/[.,;:]$/.test(text);
      const level =
        q.h > bodySize * 1.45
          ? "h2"
          : (q.h > bodySize * 1.08 && text.length < 160) ||
              (short && bodyFont && q.font !== bodyFont && /^[A-Z0-9]/.test(text))
            ? "h3"
            : "p";
      return { text, level };
    })
    .filter((q) => q.text.length > 1 && !/^(\d{1,4}|page \d+( of \d+)?|\d+ \/ \d+)$/i.test(q.text));
}

function mainFont(items) {
  const c = {};
  for (const i of items) if (i.str) c[i.fontName] = (c[i.fontName] || 0) + i.str.length;
  return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

function joinPages(pagesParas) {
  for (let k = 1; k < pagesParas.length; k++) {
    const a = pagesParas[k - 1],
      b = pagesParas[k];
    const last = a[a.length - 1],
      first = b[0];
    if (
      last &&
      first &&
      last.level === "p" &&
      first.level === "p" &&
      !/[.?!:"”)]$/.test(last.text) &&
      /^[a-z(]/.test(first.text)
    ) {
      last.text = /[A-Za-z]-$/.test(last.text)
        ? last.text.slice(0, -1) + first.text
        : last.text + " " + first.text;
      b.shift();
    }
  }
  return pagesParas;
}

async function load(src) {
  doc.innerHTML = `<div id="empty">读取 PDF…</div>`;
  total = done = failed = 0;
  prog();
  let pdf;
  try {
    pdf = await pdfjs.getDocument({
      ...src,
      isEvalSupported: false,
      cMapUrl: chrome.runtime.getURL("lib/pdfjs/cmaps/"),
      cMapPacked: true,
      standardFontDataUrl: chrome.runtime.getURL("lib/pdfjs/standard_fonts/"),
    }).promise;
  } catch (e) {
    console.warn("[ft:pdf] getDocument failed", e);
    doc.innerHTML = `<div id="empty" class="err"><span></span><br><br>如果是本机档案（file://），请到 chrome://extensions → FastTranslate → 详细资料，打开「允许存取档案网址」，或用上方「打开本地 PDF」。</div>`;
    doc.querySelector("#empty span").textContent = "无法读取 PDF：" + e.message;
    return;
  }
  const meta = await pdf.getMetadata().catch(() => null);
  const title = meta?.info?.Title || srcName;
  $("title").textContent = title;
  document.title = `${title}（双语）`;

  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) pages.push((await (await pdf.getPage(n)).getTextContent()).items);
  const bodySize = median(
    pages
      .flat()
      .filter((i) => i.str?.trim())
      .map((i) => Math.abs(i.transform[3])),
  );
  const bodyFont = mainFont(pages.flat());
  const paged = joinPages(pages.map((items) => pageParagraphs(items, bodySize, bodyFont)));

  doc.innerHTML = "";
  const jobs = [];
  paged.forEach((paras, k) => {
    const pg = document.createElement("div");
    pg.className = "pg";
    pg.textContent = `— 第 ${k + 1} 页 —`;
    doc.append(pg);
    for (const para of paras) {
      const en = document.createElement(para.level);
      en.className = "en";
      en.textContent = para.text;
      doc.append(en);
      if (FTBi.needsTranslation(para.text)) {
        const zh = document.createElement("div");
        zh.className = "zh wait";
        zh.textContent = "…";
        doc.append(zh);
        jobs.push({ text: para.text, zh });
      }
    }
  });
  if (!jobs.length) {
    doc.insertAdjacentHTML(
      "afterbegin",
      `<div id="empty">这份 PDF 没有可取出的英文文字（可能是扫描图片档，需要 OCR）。</div>`,
    );
    return;
  }
  total = jobs.length;
  prog();
  for (let i = 0; i < jobs.length; i += BATCH_SIZE) {
    const b = jobs.slice(i, i + BATCH_SIZE);
    try {
      const out = await FTBi.translate(
        b.map((j) => j.text),
        { context: `PDF 文件：${title}` },
      );
      b.forEach((j, k) => {
        j.zh.textContent = out[k] || "";
        j.zh.classList.remove("wait");
      });
    } catch (e) {
      console.warn("[ft:pdf] translate batch failed", e);
      b.forEach((j) => {
        j.zh.textContent = "翻译失败：" + e.message;
        j.zh.classList.add("err");
      });
      failed += b.length;
    }
    done = Math.min(total, i + b.length);
    prog();
  }
}

$("file").onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  srcName = f.name.replace(/\.pdf$/i, "");
  load({ data: new Uint8Array(await f.arrayBuffer()) });
};
$("mode").onclick = () => {
  const z = document.body.classList.toggle("zh-only");
  $("mode").textContent = z ? "翻譯對照" : "只看中文";
};
$("save").onclick = () => window.print();

const url = new URLSearchParams(location.search).get("file");
if (url) {
  srcName = decodeURIComponent(url.split(/[?#]/)[0].split("/").pop() || "document").replace(/\.pdf$/i, "");
  load({ url });
} else
  doc.innerHTML = `<div id="empty">按右上角「打开本地 PDF」选择档案，或在浏览器开着 PDF 时按右键 →「FastTranslate：PDF 双语对照」。</div>`;
