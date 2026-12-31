(() => {
  const DRAFT_KEY = "popupDraft";
  const src = document.getElementById("src");
  const go = document.getElementById("go");

  const syncButton = () => {
    go.disabled = !src.value.trim();
  };
  const saveDraft = () => chrome.storage.session?.set({ [DRAFT_KEY]: src.value }).catch(() => {});

  function translate() {
    const text = src.value.trim();
    if (!text) return;
    saveDraft();
    window.FTPopup?.translate(text);
  }

  go.addEventListener("click", translate);
  src.addEventListener("input", () => {
    syncButton();
    saveDraft();
  });
  src.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      translate();
    }
  });
  document.getElementById("opt").addEventListener("click", (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
    window.close();
  });

  chrome.storage.session
    ?.get(DRAFT_KEY)
    .then((r) => {
      if (r?.[DRAFT_KEY] && !src.value) {
        src.value = r[DRAFT_KEY];
        src.select();
      }
      syncButton();
    })
    .catch(() => syncButton());
})();
