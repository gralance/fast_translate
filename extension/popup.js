// FastTranslate 弹出窗口（日志前缀 [ft:popup]）：贴上文字 → 按 Translate → 用与 Alt+T 相同的卡片显示翻译与发音
(() => {
  const DRAFT_KEY = "popupDraft";
  const src = document.getElementById("src");
  const go = document.getElementById("go");

  const syncButton = () => { go.disabled = !src.value.trim(); };
  const saveDraft = () => chrome.storage.session?.set({ [DRAFT_KEY]: src.value }).catch(() => {});

  function translate() {
    const text = src.value.trim();
    if (!text) return;
    saveDraft();
    window.FTPopup?.translate(text);
  }

  go.addEventListener("click", translate);
  src.addEventListener("input", () => { syncButton(); saveDraft(); });
  src.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); translate(); }
  });
  document.getElementById("opt").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); window.close(); });

  // 重新打开弹出窗口时保留上次输入的文字（只存在本次浏览器工作阶段）
  chrome.storage.session?.get(DRAFT_KEY).then((r) => {
    if (r?.[DRAFT_KEY] && !src.value) { src.value = r[DRAFT_KEY]; src.select(); }
    syncButton();
  }).catch(() => syncButton());
})();
