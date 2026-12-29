// FTStore：IndexedDB 持久缓存（background service worker 与 offscreen 共用）
// stores: enrich（大模型结果）, audio（朗读音频）, attempts（跟读评分记录）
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
      r.onerror = () => { dbP = null; rej(r.error); };
    });
    return dbP;
  }
  const tx = async (store, mode, fn) => {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req?.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error(`[ft:store] transaction aborted (${store})`)); // 例如超出配额
    });
  };
  g.FTStore = {
    get: (store, key) => tx(store, "readonly", (s) => s.get(key)).catch(() => undefined),
    put: (store, key, val) => tx(store, "readwrite", (s) => (key == null ? s.put(val) : s.put(val, key))).catch(() => {}),
    entries: async (store) => {
      const d = await db();
      return new Promise((res) => {
        const out = [], req = d.transaction(store).objectStore(store).openCursor();
        req.onsuccess = () => { const c = req.result; if (c) { out.push([c.key, c.value]); c.continue(); } else res(out); };
        req.onerror = () => res(out);
      });
    },
    all: (store) => tx(store, "readonly", (s) => s.getAll()).catch(() => []),
    count: (store) => tx(store, "readonly", (s) => s.count()).catch(() => 0),
    clear: (store) => tx(store, "readwrite", (s) => s.clear()).catch(() => {}),
  };
})(self);
