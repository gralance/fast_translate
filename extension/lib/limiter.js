(function (g) {
  if (g.FTLimiter) return;
  const abortError = () => new DOMException("aborted", "AbortError");

  /**
   * Creates a concurrency limiter.
   * @param {number} max concurrent tasks
   * @returns {{run: (signal: AbortSignal|undefined, fn: () => Promise<any>) => Promise<any>}}
   */
  function create(max) {
    let active = 0;
    const queue = [];

    function acquire(signal) {
      if (signal?.aborted) return Promise.reject(abortError());
      if (active < max) {
        active++;
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        const waiter = { signal };
        waiter.grant = () => {
          signal?.removeEventListener("abort", waiter.onAbort);
          resolve();
        };
        waiter.onAbort = () => {
          const i = queue.indexOf(waiter);
          if (i >= 0) queue.splice(i, 1);
          reject(abortError());
        };
        signal?.addEventListener("abort", waiter.onAbort, { once: true });
        queue.push(waiter);
      });
    }

    function release() {
      const next = queue.shift();
      if (next) next.grant();
      else active--;
    }

    async function run(signal, fn) {
      await acquire(signal);
      try {
        return await fn();
      } finally {
        release();
      }
    }

    return {
      run,
      get active() {
        return active;
      },
      get queued() {
        return queue.length;
      },
    };
  }

  g.FTLimiter = { create };
})(typeof self !== "undefined" ? self : globalThis);
