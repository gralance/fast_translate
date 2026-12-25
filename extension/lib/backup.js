// FTBackup：每日把 IndexedDB（attempts、enrich）与设定（不含 API key）导出为 JSON，
// 存到 下载/FastTranslate-backup/（该文件夹由 scripts/setup_icloud_backup.sh 链接到 iCloud Drive）。
// rolling：只保留最近 KEEP_DAYS 天的备份档。依赖 lib/store.js。
(function (g) {
  const DIR = "FastTranslate-backup";
  const KEEP_DAYS = 3;
  const DAY = 24 * 60 * 60 * 1000;
  const STORES = ["attempts", "enrich"];
  const isSecret = (k) => /key$/i.test(k);

  async function snapshot() {
    const data = {};
    for (const st of STORES) data[st] = await FTStore.entries(st);
    const settings = await chrome.storage.local.get(null);
    for (const k of Object.keys(settings)) if (isSecret(k) || k.startsWith("ft_backup")) delete settings[k];
    return { app: "FastTranslate", version: 1, exportedAt: new Date().toISOString(), settings, data };
  }

  function toDataUrl(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return "data:application/json;base64," + btoa(bin);
  }

  async function prune() {
    const { ft_backups = [] } = await chrome.storage.local.get("ft_backups");
    const cutoff = Date.now() - KEEP_DAYS * DAY;
    const keep = [];
    for (const b of ft_backups) {
      if (b.ts >= cutoff) { keep.push(b); continue; }
      try { await chrome.downloads.removeFile(b.id); } catch {}
      try { await chrome.downloads.erase({ id: b.id }); } catch {}
    }
    await chrome.storage.local.set({ ft_backups: keep });
  }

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

  async function runIfDue() {
    const { ft_backup_last = 0 } = await chrome.storage.local.get("ft_backup_last");
    if (Date.now() - ft_backup_last >= DAY - 5 * 60 * 1000) await run();
  }

  async function restore(obj) {
    if (obj?.app !== "FastTranslate" || !obj.data) throw new Error("不是 FastTranslate 备份档");
    for (const st of STORES) for (const [k, v] of obj.data[st] || []) await FTStore.put(st, st === "attempts" ? null : k, v);
    if (obj.settings) await chrome.storage.local.set(obj.settings);
  }

  g.FTBackup = { run, runIfDue, restore, snapshot };
})(self);
