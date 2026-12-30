// FTUtil：各处共用的小工具（纯函数，无 chrome API 依赖，可在 node 单元测试）
// 载入位置：background（importScripts）、offscreen.html、options.html、content script
(function (g) {
  if (g.FTUtil) return;

  const HTML_ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => HTML_ESC[c]);

  // 除错报告用：深层复制并遮罩秘密。名字以 Key 结尾的栏位只留「是否设定、长度」；
  // 任何字串里出现的已知金钥或 sk-… 样式都换成遮罩（错误讯息、trace 可能夹带金钥）
  const maskSecret = (v) => (v ? `set (${String(v).length} chars)` : "");
  function redactSecrets(value, secrets = []) {
    const known = secrets.filter((k) => typeof k === "string" && k.length >= 8);
    const scrub = (str) => {
      for (const k of known) str = str.split(k).join("[REDACTED]");
      return str.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "sk-[REDACTED]");
    };
    const walk = (v, key, depth) => {
      if (typeof key === "string" && /key$/i.test(key) && typeof v === "string") return maskSecret(v);
      if (typeof v === "string") return scrub(v);
      if (!v || typeof v !== "object" || depth > 20) return v;
      if (Array.isArray(v)) return v.map((x) => walk(x, null, depth + 1));
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k, depth + 1)]));
    };
    return walk(value, null, 0);
  }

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

  // 卡片的连音清单：同一对词＋同一规则只留一次；弱读每个词只留第一次，另外分组成一行
  // items: [{span, rule, ...}] → { main: [{item, i}], weak: [{item, i}] }（i 是原本的索引，点读用）
  function organizeLinking(items, { showWeak = true } = {}) {
    const main = [], weak = [], seenPair = new Set(), seenWeak = new Set();
    (items || []).forEach((item, i) => {
      const span = String(item.span || "").toLowerCase().replace(/\s+/g, " ").trim();
      if (!span) return;
      if (/弱读|弱讀/.test(item.rule || "")) {
        if (!showWeak || seenWeak.has(span)) return;
        seenWeak.add(span); weak.push({ item, i });
      } else {
        const k = `${span}|${item.rule}`;
        if (seenPair.has(k)) return;
        seenPair.add(k); main.push({ item, i });
      }
    });
    return { main, weak };
  }

  g.FTUtil = { escapeHtml, redactSecrets, bytesToBase64, LRU, splitLines, parseJsonLine, extractJsonObject, organizeLinking };
})(typeof self !== "undefined" ? self : globalThis);
