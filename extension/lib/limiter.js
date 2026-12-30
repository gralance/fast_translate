// FTLimiter：同時進行的非同步工作上限（超過就排隊；被中止的排隊工作直接放棄）
//   釋放名額時直接交給下一個排隊者（不先歸還），新來的呼叫不能插隊而超過上限
(function (g) {
  if (g.FTLimiter) return;
  const abortError = () => new DOMException("aborted", "AbortError");

  function create(max) {
    let active = 0;
    const queue = []; // [{ grant, onAbort, signal }]

    function acquire(signal) {
      if (signal?.aborted) return Promise.reject(abortError());
      if (active < max) { active++; return Promise.resolve(); }
      return new Promise((resolve, reject) => {
        const waiter = { signal };
        waiter.grant = () => { signal?.removeEventListener("abort", waiter.onAbort); resolve(); };
        waiter.onAbort = () => { const i = queue.indexOf(waiter); if (i >= 0) queue.splice(i, 1); reject(abortError()); };
        signal?.addEventListener("abort", waiter.onAbort, { once: true });
        queue.push(waiter);
      });
    }

    function release() {
      const next = queue.shift();
      if (next) next.grant(); // 名額直接轉交，active 不變
      else active--;
    }

    async function run(signal, fn) {
      await acquire(signal);
      try { return await fn(); } finally { release(); }
    }

    return { run, get active() { return active; }, get queued() { return queue.length; } };
  }

  g.FTLimiter = { create };
})(typeof self !== "undefined" ? self : globalThis);
