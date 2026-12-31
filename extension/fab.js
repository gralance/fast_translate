// 网页右下角的浮动按钮（日志前缀 [ft:fab]）：点一下整页翻译对照，再点一下回到原文。
// 只在最上层框架显示；与右键选单 / 快捷键共用 background 的 toggleBilingualPage
(() => {
  if (window.top !== window || document.documentElement.dataset.ftEmbed) return;
  if (location.protocol === "chrome-extension:") return;
  const VERSION = chrome.runtime.getManifest().version;
  const prev = window.__ftFab;
  if (prev?.version === VERSION) return;
  try { prev?.teardown?.(); } catch { /* 旧版已失效 */ }

  let host = null, btn = null, busy = false;
  const isOn = () => !!self.__ftPage?.on; // page.js 与 content script 同一个 isolated world
  const paint = () => {
    if (!btn) return;
    const on = isOn();
    btn.textContent = on ? "原" : "譯";
    btn.title = on ? "FastTranslate：回到原文" : "FastTranslate：翻譯對照此網頁";
    btn.classList.toggle("on", on);
  };

  function mount(y) {
    if (host || !document.body) return;
    host = document.createElement("fast-translate-fab");
    host.style.cssText = "all:initial;position:fixed;right:14px;z-index:2147483646;";
    host.style.bottom = `${y}px`;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>
      button{all:unset;box-sizing:border-box;width:36px;height:36px;border-radius:50%;display:flex;align-items:center;justify-content:center;
        font:600 15px/1 -apple-system,"PingFang TC",sans-serif;color:#fff;background:#2563eb;box-shadow:0 2px 8px rgba(0,0,0,.25);
        cursor:pointer;opacity:.55;transition:opacity .15s,transform .15s;user-select:none}
      button:hover,button.on{opacity:1}
      button:hover{transform:scale(1.08)}
      button.on{background:#475569}
      button.busy{opacity:.4;cursor:progress}
    </style><button type="button" aria-label="FastTranslate"></button>`;
    btn = root.querySelector("button");
    paint();

    // 可上下拖曳（位置记在 pageFabY）；拖动超过 4px 不算点击
    let drag = null;
    btn.addEventListener("pointerdown", (e) => { drag = { y0: e.clientY, b0: parseFloat(host.style.bottom), moved: false }; btn.setPointerCapture(e.pointerId); });
    btn.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dy = e.clientY - drag.y0;
      if (Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) host.style.bottom = `${Math.min(innerHeight - 50, Math.max(8, drag.b0 - dy))}px`;
    });
    btn.addEventListener("pointerup", () => {
      const d = drag; drag = null;
      if (!d) return;
      if (d.moved) return void chrome.storage.local.set({ pageFabY: Math.round(parseFloat(host.style.bottom)) }).catch(() => {});
      toggle();
    });
    document.documentElement.appendChild(host);
  }

  async function toggle() {
    if (busy) return;
    busy = true; btn.classList.add("busy");
    try {
      const r = await chrome.runtime.sendMessage({ type: "ft-page-toggle" });
      if (!r?.ok) console.warn("[ft:fab] toggle failed", r?.error);
    } catch (e) { console.warn("[ft:fab] toggle failed (extension reloaded? refresh the page)", e); }
    busy = false; btn?.classList.remove("busy"); paint();
  }

  const unmount = () => { host?.remove(); host = btn = null; };
  const apply = (s) => (s.pageFab ? mount(s.pageFabY) : unmount());
  chrome.storage.local.get({ pageFab: true, pageFabY: 96 }).then(apply).catch((e) => console.warn("[ft:fab] settings", e));
  const onStore = (ch, area) => {
    if (area !== "local" || !("pageFab" in ch)) return;
    chrome.storage.local.get({ pageFab: true, pageFabY: 96 }).then(apply).catch(() => {});
  };
  const onMsg = (m) => { if (m?.type === "ft-page-state") paint(); };
  chrome.storage.onChanged.addListener(onStore);
  chrome.runtime.onMessage.addListener(onMsg);
  window.__ftFab = { version: VERSION, teardown: () => { unmount(); chrome.storage.onChanged.removeListener(onStore); chrome.runtime.onMessage.removeListener(onMsg); } };
})();
