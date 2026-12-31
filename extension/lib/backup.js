(function (g) {
  const DIR = "FastTranslate-backup";
  const KEEP_DAYS = 3;
  const DAY = 24 * 60 * 60 * 1000;
  const STORES = ["attempts", "enrich"];
  const isSecret = (k) => /key$/i.test(k);

  /**
   * Collects every store and the settings (secrets removed) into a backup object.
   * @returns {Promise<object>}
   */
  async function snapshot() {
    const data = {};
    for (const st of STORES) data[st] = await FTStore.entries(st);
    const settings = await chrome.storage.local.get(null);
    for (const k of Object.keys(settings)) if (isSecret(k) || k.startsWith("ft_backup")) delete settings[k];
    return { app: "FastTranslate", version: 1, exportedAt: new Date().toISOString(), settings, data };
  }

  function toDataUrl(obj) {
    return (
      "data:application/json;base64," + FTUtil.bytesToBase64(new TextEncoder().encode(JSON.stringify(obj)))
    );
  }

  async function prune() {
    const { ft_backups = [] } = await chrome.storage.local.get("ft_backups");
    const cutoff = Date.now() - KEEP_DAYS * DAY;
    const keep = [];
    for (const b of ft_backups) {
      if (b.ts >= cutoff) {
        keep.push(b);
        continue;
      }
      try {
        await chrome.downloads.removeFile(b.id);
      } catch {}
      try {
        await chrome.downloads.erase({ id: b.id });
      } catch {}
    }
    await chrome.storage.local.set({ ft_backups: keep });
  }

  /**
   * Downloads a JSON backup of saved data and settings (without API keys).
   * @returns {Promise<string>} the backup date stamp
   */
  async function run() {
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const id = await chrome.downloads.download({
      url: toDataUrl(await snapshot()),
      filename: `${DIR}/fasttranslate-${stamp}.json`,
      conflictAction: "overwrite",
      saveAs: false,
    });
    const { ft_backups = [] } = await chrome.storage.local.get("ft_backups");
    await chrome.storage.local.set({
      ft_backups: [...ft_backups.filter((b) => b.stamp !== stamp), { id, ts: Date.now(), stamp }],
      ft_backup_last: Date.now(),
    });
    await prune();
    return stamp;
  }

  /** Runs a backup when the last one is about a day old. */
  async function runIfDue() {
    const { ft_backup_last = 0 } = await chrome.storage.local.get("ft_backup_last");
    if (Date.now() - ft_backup_last >= DAY - 5 * 60 * 1000) await run();
  }

  /**
   * Restores stores and settings from a backup object.
   * @param {object} obj parsed backup file
   * @throws {Error} when obj is not a FastTranslate backup
   */
  async function restore(obj) {
    if (obj?.app !== "FastTranslate" || !obj.data) throw new Error("不是 FastTranslate 备份档");
    for (const st of STORES)
      for (const [k, v] of obj.data[st] || []) await FTStore.put(st, st === "attempts" ? null : k, v);
    if (obj.settings) await chrome.storage.local.set(obj.settings);
  }

  g.FTBackup = { run, runIfDue, restore, snapshot };
})(self);
