(function (g) {
  let dbP = null;
  function db() {
    dbP ??= new Promise((res, rej) => {
      const r = indexedDB.open("fasttranslate", 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore("enrich");
        d.createObjectStore("audio");
        d.createObjectStore("attempts", { keyPath: "ts" });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => {
        dbP = null;
        rej(r.error);
      };
      r.onblocked = () => console.warn("[ft:store] open blocked by another connection");
    });
    return dbP;
  }
  const STORE_TIMEOUT_MS = 1500;
  const withTimeout = (p, what) => {
    let timer;
    return Promise.race([
      p,
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error(`[ft:store] ${what} timed out`)), STORE_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
  };
  const tx = (store, mode, fn) =>
    withTimeout(txRaw(store, mode, fn), `${mode} ${store}`).catch((e) => {
      console.warn(e.message || e);
      throw e;
    });
  const txRaw = async (store, mode, fn) => {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req?.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error(`[ft:store] transaction aborted (${store})`));
    });
  };
  g.FTStore = {
    /** Reads a value; resolves undefined on error. */
    get: (store, key) => tx(store, "readonly", (s) => s.get(key)).catch(() => undefined),
    /** Writes a value (key null = auto-increment store). */
    put: (store, key, val) =>
      tx(store, "readwrite", (s) => (key == null ? s.put(val) : s.put(val, key))).catch(() => {}),
    /**
     * Lists [key, value] pairs of a store.
     * @returns {Promise<Array<[any, any]>>}
     */
    entries: async (store) => {
      const d = await db();
      return new Promise((res) => {
        const out = [],
          req = d.transaction(store).objectStore(store).openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (c) {
            out.push([c.key, c.value]);
            c.continue();
          } else res(out);
        };
        req.onerror = () => res(out);
      });
    },
    /** Lists all values of a store. */
    all: (store) => tx(store, "readonly", (s) => s.getAll()).catch(() => []),
    /** Counts the values of a store. */
    count: (store) => tx(store, "readonly", (s) => s.count()).catch(() => 0),
    /** Deletes everything in a store. */
    clear: (store) => tx(store, "readwrite", (s) => s.clear()).catch(() => {}),
  };
})(self);
