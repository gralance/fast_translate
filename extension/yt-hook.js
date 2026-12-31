(() => {
  if (window.__ftYtHook) return;
  window.__ftYtHook = true;
  const got = (window.__ftTT = []);
  const send = (url, body) => {
    if (!body) return;
    const m = { url, body };
    got.push(m);
    if (got.length > 6) got.shift();
    window.postMessage({ __ftTimedtext: m }, location.origin);
  };
  const isTT = (u) => typeof u === "string" && u.includes("/api/timedtext");

  const of = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input?.url;
    const p = of.apply(this, arguments);
    if (isTT(url))
      p.then((r) => r.clone().text())
        .then((t) => send(url, t))
        .catch(() => {});
    return p;
  };

  const oo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (isTT(String(url))) {
      this.addEventListener("load", () => {
        try {
          send(
            String(url),
            this.responseType === "" || this.responseType === "text"
              ? this.responseText
              : typeof this.response === "string"
                ? this.response
                : JSON.stringify(this.response),
          );
        } catch {}
      });
    }
    return oo.apply(this, arguments);
  };

  window.addEventListener("message", (e) => {
    if (e.source === window && e.data?.__ftTTReplay)
      got.forEach((m) => window.postMessage({ __ftTimedtext: m }, location.origin));
  });
})();
