// FTUtil：各处共用的小工具（纯函数，无 chrome API 依赖，可在 node 单元测试）
// 载入位置：background（importScripts）、offscreen.html、options.html、content script
(function (g) {
  if (g.FTUtil) return;

  const HTML_ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => HTML_ESC[c]);

  // Uint8Array → base64；分块避免 String.fromCharCode 参数过多
  function bytesToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  // 简单的内存 LRU（Map 保留插入顺序）
  class LRU {
    constructor(max) { this.max = max; this.map = new Map(); }
    get(k) {
      if (!this.map.has(k)) return undefined;
      const v = this.map.get(k);
      this.map.delete(k); this.map.set(k, v);
      return v;
    }
    set(k, v) {
      this.map.delete(k);
      this.map.set(k, v);
      if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    }
    delete(k) { this.map.delete(k); }
  }

  // 把任意切块的文字流切成完整行（不含换行），最后一段没换行也会送出
  async function* splitLines(chunks) {
    let buf = "";
    for await (const c of chunks) {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        yield buf.slice(0, i);
        buf = buf.slice(i + 1);
      }
    }
    if (buf) yield buf;
  }

  // 一行 JSON Lines → 对象；不是 JSON 对象就回 null（模型偶尔夹杂杂讯）
  function parseJsonLine(line) {
    line = line.trim();
    if (!line.startsWith("{")) return null;
    try { return JSON.parse(line); } catch { return null; }
  }

  // 从模型回覆中取出第一个 {...} JSON 对象；失败回 null
  function extractJsonObject(text) {
    const m = String(text || "").match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch { return null; }
  }

  g.FTUtil = { escapeHtml, bytesToBase64, LRU, splitLines, parseJsonLine, extractJsonObject };
})(typeof self !== "undefined" ? self : globalThis);
