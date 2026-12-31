(() => {
  if (self.FTBiQueue) return;

  /**
   * Tells whether a page paragraph is worth translating (long enough, not already Chinese).
   * @param {string} text
   * @returns {boolean}
   */
  function shouldTranslate(text) {
    if (!text || text.length < 4 || text.length > 5000) return false;
    const L = self.FTLang;
    if (L ? L.isMostlyChinese(text) : /[\u4e00-\u9fff]{4}/.test(text)) return false;
    const words = (text.match(/[A-Za-z\u00c0-\u024f\u0400-\u04ff]{2,}/g) || []).length;
    if (words >= 2) return true;
    const cjk = (text.match(/[\u3040-\u30ff\uac00-\ud7af\u3400-\u9fff]/g) || []).length;
    return cjk >= 4;
  }

  function pickBatch(items, maxItems, maxChars) {
    const sorted = [...items].sort((a, b) => a.prio - b.prio || b.seq - a.seq);
    const batch = [];
    let chars = 0;
    for (const it of sorted) {
      if (batch.length >= maxItems) break;
      if (batch.length && chars + it.text.length > maxChars) continue;
      batch.push(it);
      chars += it.text.length;
    }
    return batch;
  }

  function runWithTimeout(run, batch, timeoutMs) {
    let timer;
    const timeout = new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error(`batch timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    return Promise.race([Promise.resolve().then(() => run(batch)), timeout]).finally(() =>
      clearTimeout(timer),
    );
  }

  /**
   * Creates a priority queue that sends paragraphs to `run` in size-limited batches.
   * @param {{run: (batch: object[]) => Promise<void>, concurrency?: number, maxItems?: number, maxChars?: number, timeoutMs?: number}} options
   * @returns {{add: Function, drop: Function, has: Function, pump: Function, takeBatch: Function, clear: Function, size: number, active: number}}
   */
  function createQueue({ run, concurrency = 3, maxItems = 8, maxChars = 2400, timeoutMs = 30000 }) {
    const pending = new Map();
    let seq = 0;
    let active = 0;

    function add(key, text, prio = 1) {
      const it = pending.get(key);
      if (it) it.prio = prio;
      else pending.set(key, { key, text, prio, seq: seq++ });
    }

    function takeBatch() {
      const batch = pickBatch(pending.values(), maxItems, maxChars);
      for (const it of batch) pending.delete(it.key);
      return batch;
    }

    function pump() {
      while (active < concurrency && pending.size) {
        active++;
        runWithTimeout(run, takeBatch(), timeoutMs)
          .catch((e) => console.warn("[ft:biqueue] batch failed", e))
          .finally(() => {
            active--;
            pump();
          });
      }
    }

    return {
      add,
      drop: (key) => pending.delete(key),
      has: (key) => pending.has(key),
      pump,
      takeBatch,
      clear: () => pending.clear(),
      get size() {
        return pending.size;
      },
      get active() {
        return active;
      },
    };
  }

  self.FTBiQueue = { createQueue, shouldTranslate };
})();
