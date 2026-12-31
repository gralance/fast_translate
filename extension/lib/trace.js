(function (g) {
  if (g.FTTrace) return;
  const MAX_TRACES = 50,
    MAX_ERRORS = 50,
    MAX_STEPS = 80;
  const isSw = typeof ServiceWorkerGlobalScope !== "undefined" && g instanceof ServiceWorkerGlobalScope;
  const starts = new Map();
  const traces = new Map();
  const errors = [];
  let saveTimer = 0;

  /**
   * New trace id.
   * @param {string} [p] prefix
   * @returns {string}
   */
  const newId = (p = "t") => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  /**
   * Short description of a text for traces (length and first 30 chars).
   * @param {string} text
   * @returns {string}
   */
  const clip = (text) => {
    const t = String(text || "");
    return `${t.length} chars "${t.slice(0, 30)}${t.length > 30 ? "…" : ""}"`;
  };
  const errInfo = (e) => ({
    message: String(e?.message || e),
    stack: String(e?.stack || "")
      .split("\n")
      .slice(0, 6)
      .join("\n"),
  });

  function scheduleSave() {
    if (!isSw || saveTimer || !chrome.storage?.session) return;
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      chrome.storage.session.set({ ft_traces: [...traces.values()], ft_errors: errors }).catch(() => {});
    }, 300);
  }

  /**
   * Stores a trace event in the service worker.
   * @param {object} ev
   */
  function record(ev) {
    if (!isSw) return;
    if (ev.error) {
      errors.push(ev);
      while (errors.length > MAX_ERRORS) errors.shift();
    }
    if (ev.id) {
      let tr = traces.get(ev.id);
      if (!tr) {
        tr = { id: ev.id, at: ev.at, steps: [] };
        traces.set(ev.id, tr);
        while (traces.size > MAX_TRACES) traces.delete(traces.keys().next().value);
      }
      if (tr.steps.length < MAX_STEPS) tr.steps.push(ev);
    }
    scheduleSave();
  }

  const forward = (ev) => {
    try {
      chrome.runtime.sendMessage({ type: "ft-trace", ev }).catch(() => {});
    } catch {}
  };

  /**
   * Records a timed step of a trace (sent to the service worker from other contexts).
   * @param {string} area
   * @param {string|null} id trace id
   * @param {string} name
   * @param {object} [extra]
   */
  function step(area, id, name, extra) {
    const now = Date.now();
    if (id && !starts.has(id)) {
      starts.set(id, now);
      if (starts.size > 200) starts.delete(starts.keys().next().value);
    }
    const ms = id ? now - starts.get(id) : 0;
    const ev = { id, area, step: name, ms, at: now, ...(extra || {}) };
    const tail = extra
      ? " " +
        Object.entries(extra)
          .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
          .join(" ")
      : "";
    (ev.error ? console.warn : console.log)(`[ft:${area}] ${id || "-"} ${name} +${ms}ms${tail}`);
    if (isSw) record(ev);
    else forward(ev);
    return ev;
  }

  /** Records an error step. */
  const error = (area, id, name, e) => step(area, id, name, { error: errInfo(e) });

  /**
   * Records uncaught errors and unhandled rejections of this context.
   * @param {string} area
   * @param {(source: string) => boolean} [filter]
   */
  function captureGlobalErrors(area, filter = () => true) {
    g.addEventListener("error", (e) => {
      if (filter(e.filename || "")) error(area, null, "uncaught error", e.error || e.message);
    });
    g.addEventListener("unhandledrejection", (e) => {
      if (filter(String(e.reason?.stack || ""))) error(area, null, "unhandled rejection", e.reason);
    });
  }

  /**
   * Recent traces and errors, restored from session storage after a restart.
   * @returns {Promise<{traces: object[], errors: object[]}>}
   */
  async function snapshot() {
    if (!traces.size && chrome.storage?.session) {
      const s = await chrome.storage.session.get(["ft_traces", "ft_errors"]).catch(() => ({}));
      for (const t of s.ft_traces || []) if (!traces.has(t.id)) traces.set(t.id, t);
      if (!errors.length) errors.push(...(s.ft_errors || []));
    }
    return { traces: [...traces.values()].reverse(), errors: [...errors].reverse() };
  }

  g.FTTrace = { newId, clip, step, error, record, captureGlobalErrors, snapshot };
})(typeof self !== "undefined" ? self : globalThis);
