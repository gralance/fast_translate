(function (g) {
  if (g.FTUtil) return;

  const HTML_ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  /**
   * Escapes text for HTML.
   * @param {*} s
   * @returns {string}
   */
  const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => HTML_ESC[c]);

  const maskSecret = (v) => (v ? `set (${String(v).length} chars)` : "");
  /**
   * Deep-copies a value with API keys masked.
   * @param {*} value
   * @param {string[]} [secrets] known secret strings
   * @returns {*}
   */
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

  /**
   * Base64-encodes bytes in chunks.
   * @param {Uint8Array} bytes
   * @returns {string}
   */
  function bytesToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  /** Least-recently-used cache with a size limit. */
  class LRU {
    constructor(max) {
      this.max = max;
      this.map = new Map();
    }
    get(k) {
      if (!this.map.has(k)) return undefined;
      const v = this.map.get(k);
      this.map.delete(k);
      this.map.set(k, v);
      return v;
    }
    set(k, v) {
      this.map.delete(k);
      this.map.set(k, v);
      if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    }
    delete(k) {
      this.map.delete(k);
    }
  }

  /**
   * Splits a stream of text chunks into lines.
   * @param {AsyncIterable<string>} chunks
   * @returns {AsyncGenerator<string>}
   */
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

  /**
   * Parses one JSON object line; null when it is not one.
   * @param {string} line
   * @returns {object|null}
   */
  function parseJsonLine(line) {
    line = line.trim();
    if (!line.startsWith("{")) return null;
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }

  /**
   * Parses the first {...} block in model output.
   * @param {string} text
   * @returns {object|null}
   */
  function extractJsonObject(text) {
    const m = String(text || "").match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      return JSON.parse(m[0]);
    } catch {
      return null;
    }
  }

  /**
   * Splits linking items into deduplicated main items and weak forms.
   * @param {object[]} items
   * @param {{showWeak?: boolean}} [options]
   * @returns {{main: {item: object, i: number}[], weak: {item: object, i: number}[]}}
   */
  function organizeLinking(items, { showWeak = true } = {}) {
    const main = [],
      weak = [],
      seenPair = new Set(),
      seenWeak = new Set();
    (items || []).forEach((item, i) => {
      const span = String(item.span || "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
      if (!span) return;
      if (/弱读|弱讀/.test(item.rule || "")) {
        if (!showWeak || seenWeak.has(span)) return;
        seenWeak.add(span);
        weak.push({ item, i });
      } else {
        const k = `${span}|${item.rule}`;
        if (seenPair.has(k)) return;
        seenPair.add(k);
        main.push({ item, i });
      }
    });
    return { main, weak };
  }

  g.FTUtil = {
    escapeHtml,
    redactSecrets,
    bytesToBase64,
    LRU,
    splitLines,
    parseJsonLine,
    extractJsonObject,
    organizeLinking,
  };
})(typeof self !== "undefined" ? self : globalThis);
