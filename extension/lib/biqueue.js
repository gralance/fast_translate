// FastTranslate 整页双语：区块筛选与翻译队列（纯逻辑，可在 node 测试）
//   - 只排队视窗内 / 附近的段落；视窗内优先（prio 0），附近次之（prio 1）
//   - 多段合并成一个请求（maxItems / maxChars），同时最多 concurrency 个请求
//   - 尚未送出的段落捲出范围时 drop() 掉，不浪费请求
(() => {
  if (self.FTBiQueue) return;

  // 值得翻译的文字：长度适中、有足够的「词」、不是以中文为主（任何非中文语言都翻）
  //   拉丁/西里尔字母：至少两个词；日文/韩文等不用空白分词的文字：至少 4 个字
  function shouldTranslate(text) {
    if (!text || text.length < 4 || text.length > 5000) return false;
    const L = self.FTLang;
    if (L ? L.isMostlyChinese(text) : /[\u4e00-\u9fff]{4}/.test(text)) return false;
    const words = (text.match(/[A-Za-z\u00c0-\u024f\u0400-\u04ff]{2,}/g) || []).length;
    if (words >= 2) return true;
    const cjk = (text.match(/[\u3040-\u30ff\uac00-\ud7af\u3400-\u9fff]/g) || []).length;
    return cjk >= 4;
  }

  function createQueue({ run, concurrency = 3, maxItems = 8, maxChars = 2400 }) {
    const pending = new Map(); // key -> { key, text, prio, seq }
    let seq = 0, active = 0;

    function add(key, text, prio = 1) {
      const it = pending.get(key);
      if (it) it.prio = prio; // 重新进入视窗时提升优先
      else pending.set(key, { key, text, prio, seq: seq++ });
    }
    const drop = (key) => pending.delete(key);
    const has = (key) => pending.has(key);

    function takeBatch() {
      const sorted = [...pending.values()].sort((a, b) => a.prio - b.prio || a.seq - b.seq);
      const batch = [];
      let chars = 0;
      for (const it of sorted) {
        if (batch.length >= maxItems) break;
        if (batch.length && chars + it.text.length > maxChars) continue;
        batch.push(it); chars += it.text.length;
      }
      for (const it of batch) pending.delete(it.key);
      return batch;
    }

    function pump() {
      while (active < concurrency && pending.size) {
        const batch = takeBatch();
        active++;
        Promise.resolve().then(() => run(batch)).catch((e) => console.warn("[ft:biqueue] batch failed", e)).finally(() => { active--; pump(); });
      }
    }
    const clear = () => pending.clear();
    return { add, drop, has, pump, takeBatch, clear, get size() { return pending.size; }, get active() { return active; } };
  }

  self.FTBiQueue = { createQueue, shouldTranslate };
})();
