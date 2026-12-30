// 設定頁：讀寫 chrome.storage.local；預設值在 lib/settings.js（FT_DEFAULTS）
const DEFAULTS = FT_DEFAULTS;
const $ = (id) => document.getElementById(id);
const esc = FTUtil.escapeHtml;
const KEYS = ["openaiKey", "anthropicKey", "googleKey"];
const mask = (k) => (k ? `已儲存（••••${k.slice(-4)}）` : "未設定");

// ---------- 分頁（hash） ----------
function showTab() {
  const t = (location.hash || "#basic").slice(1);
  document.querySelectorAll("section").forEach((s) => s.classList.toggle("on", s.id === "tab-" + t));
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#" + t));
}
addEventListener("hashchange", showTab); showTab();

// ---------- 載入 ----------
let cur = {};
function renderKeys() {
  for (const k of KEYS) { const st = $(k + "-state"); st.textContent = mask(cur[k]); st.classList.toggle("none", !cur[k]); }
  const need = cur.provider === "claude" ? "anthropicKey" : "openaiKey";
  const b = $("noKey");
  b.hidden = !!cur[need];
  b.textContent = `尚未設定 ${cur.provider === "claude" ? "Anthropic" : "OpenAI"} API Key：選字卡片的大模型功能將無法使用，請在下方貼上金鑰。`;
}
function fillForm(s) {
  for (const k in DEFAULTS) {
    const el = $(k);
    if (!el || KEYS.includes(k)) continue; // 金钥栏位永远留空，只显示遮罩状态
    if (typeof DEFAULTS[k] === "boolean") { el.checked = s[k]; continue; }
    el.value = s[k];
    if (el.tagName === "SELECT" && el.value !== s[k]) el.value = DEFAULTS[k]; // 舊值已不在選單中
  }
}
chrome.storage.local.get(DEFAULTS, (s) => { cur = s; fillForm(s); renderKeys(); });

// ---------- 自動儲存 ----------
let flashT;
function flash() { $("saved").classList.add("show"); clearTimeout(flashT); flashT = setTimeout(() => $("saved").classList.remove("show"), 1200); }
async function save(o) { Object.assign(cur, o); await chrome.storage.local.set(o); renderKeys(); flash(); }

// 栏位 → 储存值；金钥留空時絕不覆寫已存的金鑰（回传 null＝不储存）
function fieldValue(k, el) {
  if (KEYS.includes(k)) { const v = el.value.trim(); if (v) el.value = ""; return v || null; }
  return typeof DEFAULTS[k] === "boolean" ? el.checked : el.value.trim() || DEFAULTS[k];
}

function bindAutoSave(k, el) {
  let timer;
  const commit = () => { const v = fieldValue(k, el); if (v !== null) save({ [k]: v }).catch((e) => console.warn("[ft:options] save failed", k, e)); };
  const debounced = () => { clearTimeout(timer); timer = setTimeout(commit, 500); };
  el.addEventListener(el.tagName === "INPUT" && el.type !== "checkbox" ? "input" : "change", debounced);
  if (el.tagName === "INPUT") el.addEventListener("blur", () => { clearTimeout(timer); commit(); });
}
for (const k in DEFAULTS) if ($(k)) bindAutoSave(k, $(k));
document.querySelectorAll("[data-clear]").forEach((b) => (b.onclick = () => {
  const k = b.dataset.clear;
  if (!cur[k] || !confirm("確定清除已儲存的金鑰？")) return;
  $(k).value = ""; save({ [k]: "" });
}));

$("test").onclick = () => {
  const port = chrome.runtime.connect({ name: "ft" });
  port.onMessage.addListener((m) => {
    $("tts-msg").textContent = m.type === "error" ? m.message : `引擎：${m.engine}`;
    port.disconnect();
  });
  port.postMessage({ type: "speak", text: "What do you want to do about it? Let me check it out.", rate: 1 });
};
$("dl").onclick = async () => {
  const t = $("tmsg");
  if (!("Translator" in self)) { t.textContent = "此 Chrome 不支援內建翻譯（Translator API）。不影響使用：翻譯由本地模型或 AI 負責，內建翻譯只是離線時的備用。"; return; }
  const opts = { sourceLanguage: "en", targetLanguage: "zh-Hant" };
  try {
    const a = await Translator.availability(opts);
    if (a === "unavailable") { t.textContent = "Chrome 內建翻譯不支援 英→繁中。不影響使用：翻譯由本地模型或 AI 負責，內建翻譯只是離線時的備用。"; return; }
    t.textContent = a === "available" ? "已就緒 ✓" : "下載中…";
    const tr = await Translator.create({ ...opts, monitor(m) { m.addEventListener("downloadprogress", (e) => (t.textContent = `下載中 ${Math.round(e.loaded * 100)}%`)); } });
    t.textContent = "已就緒 ✓ 測試：" + (await tr.translate("Hello, how are you?"));
  } catch (e) { t.textContent = "失敗：" + e.message; }
};

// ---------- 麥克風授權（擴充頁面才能彈出授權視窗） ----------
$("mic").onclick = async () => {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    $("micmsg").textContent = " 已授權 ✓";
  } catch (e) { $("micmsg").textContent = " 授權失敗：" + e.message; }
};
navigator.permissions?.query({ name: "microphone" }).then((p) => { if (p.state === "granted") $("micmsg").textContent = " 已授權 ✓"; });

// ---------- 發音報告 ----------
const CAT = {
  th: "th 音 /θ ð/", v_w: "v 與 w", l_n: "l 與 n", r: "r 音", final_consonant: "詞尾輔音", vowel_length: "長短元音",
  ae_e: "/æ/ 與 /ɛ/", schwa: "弱讀 /ə/", flap_t: "閃音 t", linking: "連音", word_stress: "單字重音",
  sentence_stress: "句子重音", intonation: "語調", s_ed_ending: "-s / -ed 詞尾", dark_l: "詞尾 l", nasal: "鼻音", other: "其他",
};
async function report() {
  const all = (await FTStore.all("attempts")).sort((a, b) => a.ts - b.ts);
  if (!all.length) { $("report").textContent = "還沒有跟讀紀錄。"; return; }
  const avg = (arr) => Math.round(arr.reduce((x, y) => x + (+y || 0), 0) / arr.length);
  const recent = all.slice(-10), first = all.slice(0, 10);
  const counts = {}, tips = {};
  for (const a of all.slice(-30)) for (const p of a.patterns || []) { counts[p.category] = (counts[p.category] || 0) + 1; tips[p.category] = p.tip; }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const dims = ["accuracy", "fluency", "linking", "prosody"], names = { accuracy: "準確", fluency: "流暢", linking: "連音", prosody: "重音語調" };
  // 紀錄內容來自網頁選取文字與模型輸出：一律跳脫，避免在擴充頁面執行注入的 HTML
  $("report").innerHTML = `
    <p>共 ${all.length} 次跟讀 · 最近 10 次平均 <b>${avg(recent.map((a) => a.overall))}</b> 分（最早 10 次 ${avg(first.map((a) => a.overall))} 分）</p>
    <p>${dims.map((d) => `${names[d]} ${avg(recent.map((a) => a.scores?.[d]))}`).join(" · ")}</p>
    <p><b>最常出現的問題（最近 30 次）</b></p>
    <ol>${top.map(([k, n]) => `<li><b>${esc(CAT[k] || k)}</b>（${n} 次）：${esc(tips[k])}</li>`).join("") || "<li>暫無</li>"}</ol>
    <p><b>最近紀錄</b></p>
    <ul>${all.slice(-8).reverse().map((a) => `<li>${new Date(a.ts).toLocaleString()} · <b>${esc(a.overall)}</b> 分 · ${esc(String(a.text || "").slice(0, 60))}</li>`).join("")}</ul>`;
}
report();

async function cacheStats() {
  const [e, a, t] = await Promise.all(["enrich", "audio", "attempts"].map((s) => FTStore.count(s)));
  const est = await navigator.storage?.estimate?.();
  $("cache").textContent = `已快取：${e} 段 AI 解說、${a} 段朗讀音訊、${t} 次跟讀紀錄${est ? `（共約 ${(est.usage / 1048576).toFixed(1)} MB）` : ""}`;
}
cacheStats();
$("clear").onclick = async () => {
  if (!confirm("清除 AI 解說與朗讀音訊快取？（跟讀紀錄會保留）")) return;
  await FTStore.clear("enrich"); await FTStore.clear("audio"); cacheStats();
};

// ---------- 備份 / 還原 ----------
const bkMsg = (t) => ($("bkmsg").textContent = " " + t);
function showLast() {
  chrome.storage.local.get("ft_backup_last", ({ ft_backup_last }) => bkMsg(ft_backup_last ? `上次備份：${new Date(ft_backup_last).toLocaleString()}` : "尚未備份"));
}
showLast();
$("bkNow").onclick = async () => {
  bkMsg("備份中…");
  const r = await chrome.runtime.sendMessage({ type: "backup-now" }).catch((e) => ({ ok: false, error: e.message }));
  r?.ok ? showLast() : bkMsg("備份失敗：" + (r?.error || "未知錯誤"));
};
$("bkRestore").onclick = () => $("bkFile").click();
$("bkFile").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const r = await chrome.runtime.sendMessage({ type: "backup-restore", data: JSON.parse(await f.text()) });
    bkMsg(r?.ok ? "還原完成 ✓（請重新整理此頁）" : "還原失敗：" + r?.error);
  } catch (err) { bkMsg("還原失敗：" + err.message); }
  e.target.value = "";
};

// ---------- 版本 / 疑難排解 ----------
$("ver").textContent = "v" + chrome.runtime.getManifest().version;
const dbgMsg = (t) => ($("dbgMsg").textContent = " " + t);
$("heal").onclick = async () => {
  dbgMsg("修復中…");
  const r = await chrome.runtime.sendMessage({ type: "ft-self-heal" }).catch((e) => ({ ok: false, error: e.message }));
  if (!r?.ok) return dbgMsg("修復失敗：" + (r?.error || "背景程式沒有回應") + "；將直接重新載入");
  dbgMsg("完成 ✓ 重新載入擴充功能…");
  setTimeout(() => chrome.runtime.reload(), 600);
};
$("dbgCopy").onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: "ft-debug-report" }).catch((e) => ({ ok: false, error: e.message }));
  if (!r?.ok) return dbgMsg("失敗：" + (r?.error || "背景程式沒有回應"));
  await navigator.clipboard.writeText(JSON.stringify(r.report, null, 2));
  dbgMsg("已複製 ✓");
};
$("dbgShow").onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: "ft-debug-report" }).catch((e) => { console.warn("[ft:options] debug report failed", e); return null; });
  const v = $("dbgView");
  v.hidden = false;
  v.textContent = !r?.ok ? "背景程式沒有回應" : [
    ...r.report.traces.map((t) => `${new Date(t.at).toLocaleTimeString()} ${t.id}\n` + t.steps.map((e) => `  +${e.ms}ms [${e.area}] ${e.step}${e.error ? " ✗ " + e.error.message : ""}`).join("\n")),
    r.report.errors.length ? "錯誤：\n" + r.report.errors.map((e) => `  ${new Date(e.at).toLocaleTimeString()} [${e.area}] ${e.step}: ${e.error.message}`).join("\n") : "",
  ].join("\n\n") || "（沒有紀錄）";
};
