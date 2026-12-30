// 安装后的欢迎页：一个按钮（使用者手势）准备 Chrome 内建翻译（en/ja/ko → 中文）与语言侦测模型，并显示引擎状态
const $ = (id) => document.getElementById(id);
const LANGS = { en: "英文", ja: "日文", ko: "韓文" };

function row(label) {
  const d = document.createElement("div");
  d.textContent = `⏳ ${label}`;
  $("list").append(d);
  return (icon, text) => { d.textContent = `${icon} ${label}${text ? "：" + text : ""}`; };
}
const progress = (set) => ({ monitor(m) { m.addEventListener("downloadprogress", (e) => set("⏳", `下載中 ${Math.round(e.loaded * 100)}%`)); } });

async function prepareTranslator(lang) {
  const set = row(`${LANGS[lang]} → 中文`);
  const plan = FTEngine.builtinPlan(await FTEngine.builtinAvailability(lang), true);
  if (!plan.target) return set("⚪", "此 Chrome 不支援");
  try {
    await Translator.create({ sourceLanguage: lang, targetLanguage: plan.target, ...progress(set) });
    set("✅", FTEngine.isSimplifiedTarget(plan.target) ? "就緒（簡體，會自動轉成台灣正體）" : "就緒");
  } catch (e) { set("❌", e.message); }
}

async function prepareDetector() {
  const set = row("語言偵測");
  if (typeof LanguageDetector === "undefined") return set("⚪", "此 Chrome 不支援（改用內建規則）");
  try { await LanguageDetector.create(progress(set)); set("✅", "就緒"); }
  catch (e) { set("❌", e.message); }
}

$("go").onclick = async () => {
  $("go").disabled = true;
  $("list").textContent = "";
  if (!("Translator" in self)) row("Chrome 內建翻譯")("⚪", "此 Chrome 不支援（翻譯會使用本地模型或 OpenAI）");
  else await Promise.all([...Object.keys(LANGS).map(prepareTranslator), prepareDetector()]); // 全部在同一個手勢內開始
  $("go").textContent = "完成 ✓";
  renderStatus();
};

async function renderStatus() {
  const st = await chrome.runtime.sendMessage({ type: "ft-engine-status" }).catch(() => null);
  if (!st?.ok) { $("status").textContent = "無法取得狀態"; return; }
  const m = FTEngine.LOCAL_MODELS[st.localModel];
  $("status").innerHTML = "";
  for (const t of [m ? `本地 App：${st.appUp ? "連線中" : "未連線"}（${m.label}）` : "本地模型：不使用", `OpenAI API Key：${st.hasKey ? "已設定" : "未設定（選填，在設定頁填入）"}`]) {
    const d = document.createElement("div"); d.textContent = t; $("status").append(d);
  }
}
renderStatus();
