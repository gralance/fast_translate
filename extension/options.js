const DEFAULTS = {
  anthropicKey: "", claudeModel: "claude-haiku-5-5", googleKey: "",
  voice: "en-US-Neural2-J", provider: "openai", openaiKey: "", openaiModel: "gpt-6-luna",
  ttsEngine: "auto", openaiTtsModel: "gpt-realtime-2.1-mini", openaiVoice: "marin", level: "TOEFL iBT 100 分（词汇量约 8,000–10,000）", prefetchAudio: true,
  vocabThreshold: "8000", evalModel: "gpt-audio-1.5", biEngine: "local",
};
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
chrome.storage.local.get(DEFAULTS, (s) => {
  for (const k in DEFAULTS) {
    const el = $(k);
    if (!el) continue;
    if (typeof DEFAULTS[k] === "boolean") { el.checked = s[k]; continue; }
    el.value = s[k];
    if (el.tagName === "SELECT" && el.value !== s[k]) el.value = DEFAULTS[k]; // 旧值已不在选单中
  }
});
function collect() {
  const o = {};
  for (const k in DEFAULTS) {
    const el = $(k);
    if (!el) continue;
    o[k] = typeof DEFAULTS[k] === "boolean" ? el.checked : el.value.trim() || (k.endsWith("Key") ? "" : DEFAULTS[k]);
  }
  return o;
}
$("save").onclick = async () => {
  await chrome.storage.local.set(collect());
  $("msg").textContent = "已保存 ✓"; setTimeout(() => ($("msg").textContent = ""), 1500);
};
$("save2").onclick = () => $("save").click();
$("test").onclick = async () => {
  await chrome.storage.local.set(collect());
  const port = chrome.runtime.connect({ name: "ft" });
  port.onMessage.addListener((m) => { $("msg").textContent = m.type === "error" ? m.message : `引擎：${m.engine}`; });
  port.postMessage({ type: "speak", text: "What do you want to do about it? Let me check it out.", rate: 1 });
};
$("dl").onclick = async () => {
  const t = $("tmsg");
  if (!("Translator" in self)) { t.textContent = "此 Chrome 版本不支持 Translator API（需 Chrome 138+），将只使用 Claude 翻译。"; return; }
  const opts = { sourceLanguage: "en", targetLanguage: "zh-Hant" };
  try {
    const a = await Translator.availability(opts);
    if (a === "unavailable") { t.textContent = "不支持 en→zh-Hant，将只使用 Claude 翻译。"; return; }
    t.textContent = a === "available" ? "已就绪 ✓" : "下载中…";
    const tr = await Translator.create({ ...opts, monitor(m) { m.addEventListener("downloadprogress", (e) => (t.textContent = `下载中 ${Math.round(e.loaded * 100)}%`)); } });
    t.textContent = "已就绪 ✓ 测试：" + (await tr.translate("Hello, how are you?"));
  } catch (e) { t.textContent = "失败：" + e.message; }
};

// ---------- 麦克风授权（扩展页面才能弹出授权视窗） ----------
$("mic").onclick = async () => {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    $("micmsg").textContent = " 已授权 ✓";
  } catch (e) { $("micmsg").textContent = " 授权失败：" + e.message; }
};
navigator.permissions?.query({ name: "microphone" }).then((p) => { if (p.state === "granted") $("micmsg").textContent = " 已授权 ✓"; });

// ---------- 发音报告 ----------
const CAT = {
  th: "th 音 /θ ð/", v_w: "v 与 w", l_n: "l 与 n", r: "r 音", final_consonant: "词尾辅音", vowel_length: "长短元音",
  ae_e: "/æ/ 与 /ɛ/", schwa: "弱读 /ə/", flap_t: "闪音 t", linking: "连音", word_stress: "单词重音",
  sentence_stress: "句子重音", intonation: "语调", s_ed_ending: "-s / -ed 词尾", dark_l: "词尾 l", nasal: "鼻音", other: "其他",
};
async function report() {
  const all = (await FTStore.all("attempts")).sort((a, b) => a.ts - b.ts);
  if (!all.length) { $("report").textContent = "还没有跟读记录。"; return; }
  const avg = (arr) => Math.round(arr.reduce((x, y) => x + (+y || 0), 0) / arr.length);
  const recent = all.slice(-10), first = all.slice(0, 10);
  const counts = {}, tips = {};
  for (const a of all.slice(-30)) for (const p of a.patterns || []) { counts[p.category] = (counts[p.category] || 0) + 1; tips[p.category] = p.tip; }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const dims = ["accuracy", "fluency", "linking", "prosody"], names = { accuracy: "准确", fluency: "流畅", linking: "连音", prosody: "重音语调" };
  // 记录内容来自网页选取文字与模型输出：一律跳脱，避免在扩展页面执行注入的 HTML
  $("report").innerHTML = `
    <p>共 ${all.length} 次跟读 · 最近 10 次平均 <b>${avg(recent.map((a) => a.overall))}</b> 分（最早 10 次 ${avg(first.map((a) => a.overall))} 分）</p>
    <p>${dims.map((d) => `${names[d]} ${avg(recent.map((a) => a.scores?.[d]))}`).join(" · ")}</p>
    <p><b>最常出现的问题（最近 30 次）</b></p>
    <ol>${top.map(([k, n]) => `<li><b>${esc(CAT[k] || k)}</b>（${n} 次）：${esc(tips[k])}</li>`).join("") || "<li>暂无</li>"}</ol>
    <p><b>最近记录</b></p>
    <ul>${all.slice(-8).reverse().map((a) => `<li>${new Date(a.ts).toLocaleString()} · <b>${esc(a.overall)}</b> 分 · ${esc(String(a.text || "").slice(0, 60))}</li>`).join("")}</ul>`;
}
report();

async function cacheStats() {
  const [e, a, t] = await Promise.all(["enrich", "audio", "attempts"].map((s) => FTStore.count(s)));
  const est = await navigator.storage?.estimate?.();
  $("cache").textContent = `已缓存：${e} 段 AI 解说、${a} 段朗读音频、${t} 次跟读记录${est ? `（共约 ${(est.usage / 1048576).toFixed(1)} MB）` : ""}`;
}
cacheStats();
$("clear").onclick = async () => {
  if (!confirm("清除 AI 解说与朗读音频缓存？（跟读记录会保留）")) return;
  await FTStore.clear("enrich"); await FTStore.clear("audio"); cacheStats();
};

// ---------- 备份 / 还原 ----------
const bkMsg = (t) => ($("bkmsg").textContent = " " + t);
function showLast() {
  chrome.storage.local.get("ft_backup_last", ({ ft_backup_last }) => bkMsg(ft_backup_last ? `上次备份：${new Date(ft_backup_last).toLocaleString()}` : "尚未备份"));
}
showLast();
$("bkNow").onclick = async () => {
  bkMsg("备份中…");
  const r = await chrome.runtime.sendMessage({ type: "backup-now" });
  r?.ok ? showLast() : bkMsg("备份失败：" + (r?.error || "未知错误"));
};
$("bkRestore").onclick = () => $("bkFile").click();
$("bkFile").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const r = await chrome.runtime.sendMessage({ type: "backup-restore", data: JSON.parse(await f.text()) });
    bkMsg(r?.ok ? "还原完成 ✓（请重新整理此页）" : "还原失败：" + r?.error);
  } catch (err) { bkMsg("还原失败：" + err.message); }
  e.target.value = "";
};
