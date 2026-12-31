const DEFAULTS = FT_DEFAULTS;
const $ = (id) => document.getElementById(id);
const esc = FTUtil.escapeHtml;
const KEYS = ["openaiKey", "customKey"];
const mask = (k) => (k ? `已儲存（••••${k.slice(-4)}）` : "未設定");

function showTab() {
  const t = (location.hash || "#basic").slice(1);
  document.querySelectorAll("section").forEach((s) => s.classList.toggle("on", s.id === "tab-" + t));
  document
    .querySelectorAll("nav a")
    .forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#" + t));
}
addEventListener("hashchange", showTab);
showTab();

let cur = {};
function renderKeys() {
  for (const k of KEYS) {
    const st = $(k + "-state");
    st.textContent = mask(cur[k]);
    st.classList.toggle("none", !cur[k]);
  }
}

const TARGETS = FTEngine.BUILTIN_TARGETS;
function pageAvailability(targets) {
  if (!("Translator" in self)) return { api: false };
  return Promise.all(
    targets.map((t) =>
      Translator.availability({ sourceLanguage: "en", targetLanguage: t }).then(
        (a) => [t, a],
        (e) => [t, `error: ${e.name}: ${e.message}`],
      ),
    ),
  ).then((r) => ({ api: true, avail: Object.fromEntries(r) }));
}
async function builtinDiag() {
  const ext = await pageAvailability(TARGETS).catch((e) => ({ api: false, error: e.message }));
  let web = null;
  try {
    const [tab] = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
    if (tab)
      web = {
        url: new URL(tab.url).host,
        ...(
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: pageAvailability,
            args: [TARGETS],
          })
        )[0].result,
      };
  } catch (e) {
    web = { api: false, error: e.message };
  }
  if (!web?.api) return { ext, web, state: web ? "unsupported" : "unknown" };
  const plan = FTEngine.builtinPlan(web.avail, false);
  return {
    ext,
    web,
    state:
      plan.action === "use" ? "available" : plan.action === "need-gesture" ? "downloadable" : "unavailable",
  };
}
const fmtAvail = (r) =>
  !r
    ? "（沒有開著的網頁可查）"
    : !r.api
      ? `沒有 Translator API${r.error ? "（" + r.error + "）" : ""}`
      : TARGETS.map((t) => `${t}=${r.avail[t]}`).join("、");

const CHROME_STATE_TEXT = {
  available: "可用",
  downloadable: "需下載（第一次點擊網頁時自動下載，或按「進階 → 下載 Chrome 內建翻譯模型」）",
  unsupported: "此 Chrome 沒有 Translator API",
  unknown: "無法判斷：請開一個一般網頁後按「重新檢查」",
};

const statusLine = (ok, text) => `<div>${ok ? "✅" : "⚪"} ${esc(text)}</div>`;

function engineLines(st, chromeState) {
  const model = FTEngine.LOCAL_MODELS[st.localModel];
  const local = !model ? "本地模型：不使用" : `本地 App：${st.appUp ? "連線中" : "未連線"}（${model.label}）`;
  const chromeText = CHROME_STATE_TEXT[chromeState] || "目前回報不可用（見下方診斷）";
  return [
    statusLine(st.appUp && !!model, local),
    statusLine(
      !!st.customModel,
      `自訂端點：${st.customModel ? "已設定（" + st.customModel + "）" : "未設定"}`,
    ),
    statusLine(st.hasKey, `OpenAI API Key：${st.hasKey ? "已設定" : "未設定"}`),
    statusLine(chromeState === "available", `Chrome 內建翻譯：${chromeText}`),
  ];
}

function chromeDiagHtml(diag, chromeOk) {
  const help = chromeOk
    ? ""
    : `<div>無法使用時：在網址列開 <code>chrome://on-device-translation-internals</code> 安裝 en - zh-Hant（日／韓文還需要 en - ja、en - ko，Chrome 經英文轉譯）；需要 Chrome 138 以上的桌面版；公司管理的 Chrome 可能被政策（TranslatorAPIAllowed）停用。</div>`;
  return `<details style="margin:2px 0 0 22px"><summary>Chrome 內建翻譯診斷（英→中，原始 availability）</summary>
      <div>網頁（${esc(diag.web?.url || "—")}，翻譯實際在這裡執行）：${esc(fmtAvail(diag.web))}</div>
      <div>擴充頁面（僅供參考，不代表網頁裡能否使用）：${esc(fmtAvail(diag.ext))}</div>
      ${help}
    </details>`;
}

const orderHtml = (order) =>
  `<div style="margin-top:4px"><b>目前的翻譯順序：</b>${order.length ? order.map((e) => esc(FTEngine.longLabel(e))).join(" → ") : "（沒有可用的引擎）"}</div>`;

const engineOrder = (st, chromeOk) =>
  FTEngine.chain({
    localModel: st.localModel,
    appUp: st.appUp,
    customModel: st.customModel,
    openaiKey: st.hasKey,
    openaiModel: st.openaiModel,
    chromeAvailable: chromeOk,
  });

function renderNoKeyBanner(order) {
  const b = $("noKey");
  b.hidden = order.length > 0 && order[0].id !== "chrome";
  b.textContent = order.length
    ? "本地 App 未連線、沒有自訂端點、也沒有 OpenAI API Key：翻譯將使用 Chrome 內建翻譯（品質較差）。請開啟課堂逐字稿 App，或在下方設定自訂端點 / OpenAI 金鑰。"
    : "沒有可用的翻譯引擎：請開啟課堂逐字稿 App，或在下方設定自訂端點 / OpenAI API Key。";
}

async function renderEngineStatus() {
  const box = $("engineStatus");
  const [st, diag] = await Promise.all([
    chrome.runtime.sendMessage({ type: "ft-engine-status" }).catch((e) => ({ ok: false, error: e.message })),
    builtinDiag(),
  ]);
  if (!st?.ok) {
    box.textContent = "無法取得狀態：" + (st?.error || "背景程式沒有回應");
    return;
  }
  const chromeOk = diag.state === "available";
  lastChromeState = diag.state;
  $("dl").hidden = chromeOk;
  if (chromeOk) $("tmsg").textContent = "網頁中已可用 ✓";
  const order = engineOrder(st, chromeOk);
  box.innerHTML = [...engineLines(st, diag.state), chromeDiagHtml(diag, chromeOk), orderHtml(order)].join("");
  renderNoKeyBanner(order);
}
let lastChromeState = "unknown";
$("recheck").onclick = renderEngineStatus;
const STATUS_KEYS = ["localModel", "openaiKey", "openaiModel", "customBaseUrl", "customModel"];
function fillForm(s) {
  for (const k in DEFAULTS) {
    const el = $(k);
    if (!el || KEYS.includes(k)) continue;
    if (typeof DEFAULTS[k] === "boolean") {
      el.checked = s[k];
      continue;
    }
    el.value = s[k];
    if (el.tagName === "SELECT" && el.value !== s[k]) el.value = DEFAULTS[k];
  }
}
chrome.storage.local.get(DEFAULTS, (s) => {
  cur = s;
  fillForm(s);
  renderKeys();
  renderEngineStatus();
});
setInterval(() => {
  if (!document.hidden) renderEngineStatus();
}, 10000);

let flashT;
function flash() {
  $("saved").classList.add("show");
  clearTimeout(flashT);
  flashT = setTimeout(() => $("saved").classList.remove("show"), 1200);
}
async function save(o) {
  Object.assign(cur, o);
  await chrome.storage.local.set(o);
  renderKeys();
  flash();
  if (Object.keys(o).some((k) => STATUS_KEYS.includes(k))) renderEngineStatus();
}

function baseUrlValue(el) {
  const raw = el.value.trim(),
    url = raw ? FTOAI.normalizeBaseUrl(raw) : "";
  const err = $("customBaseUrl-err");
  err.hidden = url !== null;
  err.textContent =
    url === null ? "網址無效：必須是 http:// 或 https:// 開頭（例如 http://localhost:11434/v1）" : "";
  return url;
}

function fieldValue(k, el) {
  if (KEYS.includes(k)) {
    const v = el.value.trim();
    if (v) el.value = "";
    return v || null;
  }
  if (k === "customBaseUrl") return baseUrlValue(el);
  return typeof DEFAULTS[k] === "boolean" ? el.checked : el.value.trim() || DEFAULTS[k];
}

function bindAutoSave(k, el) {
  let timer;
  const commit = () => {
    const v = fieldValue(k, el);
    if (v !== null) save({ [k]: v }).catch((e) => console.warn("[ft:options] save failed", k, e));
  };
  const debounced = () => {
    clearTimeout(timer);
    timer = setTimeout(commit, 500);
  };
  el.addEventListener(el.tagName === "INPUT" && el.type !== "checkbox" ? "input" : "change", debounced);
  if (el.tagName === "INPUT")
    el.addEventListener("blur", () => {
      clearTimeout(timer);
      commit();
    });
}
for (const k in DEFAULTS) if ($(k)) bindAutoSave(k, $(k));
document.querySelectorAll("[data-clear]").forEach(
  (b) =>
    (b.onclick = () => {
      const k = b.dataset.clear;
      if (!cur[k] || !confirm("確定清除已儲存的金鑰？")) return;
      $(k).value = "";
      save({ [k]: "" });
    }),
);

$("customTest").onclick = async () => {
  const msg = $("customMsg");
  const baseUrl = baseUrlValue($("customBaseUrl"));
  if (!baseUrl) {
    msg.textContent = baseUrl === null ? " 網址無效" : " 請先填 Base URL";
    return;
  }
  msg.textContent = " 連線中…";
  const r = await chrome.runtime
    .sendMessage({ type: "ft-custom-test", baseUrl, key: $("customKey").value.trim() || undefined })
    .catch((e) => ({ ok: false, error: e.message }));
  if (!r?.ok) {
    msg.textContent = " 失敗：" + (r?.error || "背景程式沒有回應");
    return;
  }
  $("customModels").replaceChildren(
    ...r.models.map((m) => Object.assign(document.createElement("option"), { value: m })),
  );
  const model = $("customModel").value.trim();
  const has = !model || r.models.includes(model);
  msg.textContent = ` 連線成功 ✓ ${r.models.length ? `${r.models.length} 個模型：${r.models.slice(0, 8).join("、")}${r.models.length > 8 ? "…" : ""}` : "（沒有回傳模型清單）"}${has || !r.models.length ? "" : `；注意：清單裡沒有「${model}」`}`;
};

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
  if (lastChromeState === "available") {
    t.textContent = "網頁中已可用 ✓，不需下載";
    return;
  }
  if (!("Translator" in self)) {
    t.textContent = "此頁面沒有 Translator API；翻譯在網頁裡執行，請看上方診斷。";
    return;
  }
  const avail = await FTEngine.builtinAvailability("en");
  const plan = FTEngine.builtinPlan(avail, true);
  if (!plan.target) {
    t.textContent = `擴充頁面回報不可用（${TARGETS.map((x) => `${x}=${avail[x]}`).join("、")}）；請看上方診斷。`;
    return;
  }
  try {
    t.textContent = plan.action === "use" ? "已就緒 ✓" : "下載中…";
    const tr = await Translator.create({
      sourceLanguage: "en",
      targetLanguage: plan.target,
      monitor(m) {
        m.addEventListener(
          "downloadprogress",
          (e) => (t.textContent = `下載中 ${Math.round(e.loaded * 100)}%`),
        );
      },
    });
    t.textContent = `已就緒 ✓（${plan.target}）測試：` + (await tr.translate("Hello, how are you?"));
    renderEngineStatus();
  } catch (e) {
    t.textContent = `失敗：${e.name}: ${e.message}`;
  }
};
$("mic").onclick = async () => {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    $("micmsg").textContent = " 已授權 ✓";
  } catch (e) {
    $("micmsg").textContent = " 授權失敗：" + e.message;
  }
};
navigator.permissions?.query({ name: "microphone" }).then((p) => {
  if (p.state === "granted") $("micmsg").textContent = " 已授權 ✓";
});

const CAT = {
  th: "th 音 /θ ð/",
  v_w: "v 與 w",
  l_n: "l 與 n",
  r: "r 音",
  final_consonant: "詞尾輔音",
  vowel_length: "長短元音",
  ae_e: "/æ/ 與 /ɛ/",
  schwa: "弱讀 /ə/",
  flap_t: "閃音 t",
  linking: "連音",
  word_stress: "單字重音",
  sentence_stress: "句子重音",
  intonation: "語調",
  s_ed_ending: "-s / -ed 詞尾",
  dark_l: "詞尾 l",
  nasal: "鼻音",
  other: "其他",
};
async function report() {
  const all = (await FTStore.all("attempts")).sort((a, b) => a.ts - b.ts);
  if (!all.length) {
    $("report").textContent = "還沒有跟讀紀錄。";
    return;
  }
  const avg = (arr) => Math.round(arr.reduce((x, y) => x + (+y || 0), 0) / arr.length);
  const recent = all.slice(-10),
    first = all.slice(0, 10);
  const counts = {},
    tips = {};
  for (const a of all.slice(-30))
    for (const p of a.patterns || []) {
      counts[p.category] = (counts[p.category] || 0) + 1;
      tips[p.category] = p.tip;
    }
  const top = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  const dims = ["accuracy", "fluency", "linking", "prosody"],
    names = { accuracy: "準確", fluency: "流暢", linking: "連音", prosody: "重音語調" };
  $("report").innerHTML = `
    <p>共 ${all.length} 次跟讀 · 最近 10 次平均 <b>${avg(recent.map((a) => a.overall))}</b> 分（最早 10 次 ${avg(first.map((a) => a.overall))} 分）</p>
    <p>${dims.map((d) => `${names[d]} ${avg(recent.map((a) => a.scores?.[d]))}`).join(" · ")}</p>
    <p><b>最常出現的問題（最近 30 次）</b></p>
    <ol>${top.map(([k, n]) => `<li><b>${esc(CAT[k] || k)}</b>（${n} 次）：${esc(tips[k])}</li>`).join("") || "<li>暫無</li>"}</ol>
    <p><b>最近紀錄</b></p>
    <ul>${all
      .slice(-8)
      .reverse()
      .map(
        (a) =>
          `<li>${new Date(a.ts).toLocaleString()} · <b>${esc(a.overall)}</b> 分 · ${esc(String(a.text || "").slice(0, 60))}</li>`,
      )
      .join("")}</ul>`;
}
report();

async function cacheStats() {
  const [e, a, t] = await Promise.all(["enrich", "audio", "attempts"].map((s) => FTStore.count(s)));
  const est = await navigator.storage?.estimate?.();
  $("cache").textContent =
    `已快取：${e} 段 AI 解說、${a} 段朗讀音訊、${t} 次跟讀紀錄${est ? `（共約 ${(est.usage / 1048576).toFixed(1)} MB）` : ""}`;
}
cacheStats();
$("clear").onclick = async () => {
  if (!confirm("清除 AI 解說與朗讀音訊快取？（跟讀紀錄會保留）")) return;
  await FTStore.clear("enrich");
  await FTStore.clear("audio");
  cacheStats();
};

const bkMsg = (t) => ($("bkmsg").textContent = " " + t);
function showLast() {
  chrome.storage.local.get("ft_backup_last", ({ ft_backup_last }) =>
    bkMsg(ft_backup_last ? `上次備份：${new Date(ft_backup_last).toLocaleString()}` : "尚未備份"),
  );
}
showLast();
$("bkNow").onclick = async () => {
  bkMsg("備份中…");
  const r = await chrome.runtime
    .sendMessage({ type: "backup-now" })
    .catch((e) => ({ ok: false, error: e.message }));
  r?.ok ? showLast() : bkMsg("備份失敗：" + (r?.error || "未知錯誤"));
};
$("bkRestore").onclick = () => $("bkFile").click();
$("bkFile").onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const r = await chrome.runtime.sendMessage({ type: "backup-restore", data: JSON.parse(await f.text()) });
    bkMsg(r?.ok ? "還原完成 ✓（請重新整理此頁）" : "還原失敗：" + r?.error);
  } catch (err) {
    bkMsg("還原失敗：" + err.message);
  }
  e.target.value = "";
};

$("ver").textContent = "v" + chrome.runtime.getManifest().version;
const dbgMsg = (t) => ($("dbgMsg").textContent = " " + t);
$("heal").onclick = async () => {
  dbgMsg("修復中…");
  const r = await chrome.runtime
    .sendMessage({ type: "ft-self-heal" })
    .catch((e) => ({ ok: false, error: e.message }));
  if (!r?.ok) return dbgMsg("修復失敗：" + (r?.error || "背景程式沒有回應") + "；將直接重新載入");
  dbgMsg("完成 ✓ 重新載入擴充功能…");
  setTimeout(() => chrome.runtime.reload(), 600);
};
$("dbgCopy").onclick = async () => {
  const r = await chrome.runtime
    .sendMessage({ type: "ft-debug-report" })
    .catch((e) => ({ ok: false, error: e.message }));
  if (!r?.ok) return dbgMsg("失敗：" + (r?.error || "背景程式沒有回應"));
  await navigator.clipboard.writeText(JSON.stringify(r.report, null, 2));
  dbgMsg("已複製 ✓");
};
$("dbgShow").onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: "ft-debug-report" }).catch((e) => {
    console.warn("[ft:options] debug report failed", e);
    return null;
  });
  const v = $("dbgView");
  v.hidden = false;
  v.textContent = !r?.ok
    ? "背景程式沒有回應"
    : [
        ...r.report.traces.map(
          (t) =>
            `${new Date(t.at).toLocaleTimeString()} ${t.id}\n` +
            t.steps
              .map((e) => `  +${e.ms}ms [${e.area}] ${e.step}${e.error ? " ✗ " + e.error.message : ""}`)
              .join("\n"),
        ),
        r.report.errors.length
          ? "錯誤：\n" +
            r.report.errors
              .map(
                (e) => `  ${new Date(e.at).toLocaleTimeString()} [${e.area}] ${e.step}: ${e.error.message}`,
              )
              .join("\n")
          : "",
      ].join("\n\n") || "（沒有紀錄）";
};
