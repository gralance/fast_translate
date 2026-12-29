// FastTranslate background service worker
importScripts("lib/store.js", "lib/backup.js");

// ---------- 每日自动备份（rolling 3 天） ----------
// service worker 每次被唤醒都会执行这里：已有 alarm 就不要重建（重建会把排程往后推）
chrome.alarms.get("ft-backup").then((a) => a || chrome.alarms.create("ft-backup", { periodInMinutes: 60, delayInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ft-backup") FTBackup.runIfDue().catch((e) => console.warn("backup", e)); });
chrome.runtime.onStartup.addListener(() => FTBackup.runIfDue().catch(() => {}));
// 负责：快捷键、调用 Claude（streaming）、调用 Google TTS、缓存、播放（经 offscreen）

const DEFAULTS = {
  provider: "openai",
  anthropicKey: "",
  claudeModel: "claude-haiku-5-5",
  googleKey: "",
  voice: "en-US-Neural2-J",
  level: "TOEFL iBT 100 分（词汇量约 8,000–10,000）",
  prefetchAudio: true,
  openaiKey: "",
  openaiModel: "gpt-6-luna",
  ttsEngine: "auto",          // auto | openai | google | system
  openaiTtsModel: "gpt-realtime-2.1-mini",
  openaiVoice: "marin",
  vocabThreshold: "8000",
  evalModel: "gpt-audio-1.5",
  biEngine: "local",           // 双语对照：local（Chrome 内建）| llm（大模型）
};

async function getSettings() {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
  // 防呆：空值或无效值一律回到默认
  for (const k in DEFAULTS) if (typeof DEFAULTS[k] === "string" && !s[k] && DEFAULTS[k]) s[k] = DEFAULTS[k];
  if (!["openai", "claude"].includes(s.provider)) s.provider = s.openaiKey ? "openai" : "claude";
  return s;
}

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg.type === "backup-now") { FTBackup.run().then((s) => reply({ ok: true, stamp: s }), (e) => reply({ ok: false, error: e.message })); return true; }
  if (msg.type === "backup-restore") { FTBackup.restore(msg.data).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message })); return true; }
  if (msg?.type === "ft-warm") ensureOffscreen().catch(() => {});
  if (msg?.type === "bi-translate") { biTranslate(msg.texts, msg.context).then((out) => reply({ ok: true, out }), (e) => reply({ ok: false, error: String(e.message || e) })); return true; }
});

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

// ---------------- 双语对照：右键选单 / 快捷键 ----------------
const isPdfUrl = (u) => /\.pdf($|[?#])/i.test(u || "");
const pdfViewer = (u) => chrome.tabs.create({ url: chrome.runtime.getURL("pdf.html") + "?file=" + encodeURIComponent(u) });
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "ft-page", title: "FastTranslate：整页双语对照（开 / 关）", contexts: ["page", "selection", "frame"] });
    chrome.contextMenus.create({ id: "ft-pdf", title: "FastTranslate：PDF 双语对照", contexts: ["page", "frame"], documentUrlPatterns: ["*://*/*.pdf", "*://*/*.pdf?*", "file:///*.pdf", "file:///*.PDF", "*://*/*.PDF"] });
    chrome.contextMenus.create({ id: "ft-pdf-link", title: "FastTranslate：用双语对照打开这个 PDF", contexts: ["link"], targetUrlPatterns: ["*://*/*.pdf", "*://*/*.pdf?*", "*://*/*.PDF"] });
  });
});
async function togglePage(tab) {
  if (!tab?.id) return;
  if (isPdfUrl(tab.url)) return pdfViewer(tab.url);
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["lib/bitrans.js", "page.js"] });
  } catch (e) {
    // 可能是 Chrome 内建 PDF 检视器（网址不以 .pdf 结尾）
    const ct = await fetch(tab.url, { method: "HEAD" }).then((r) => r.headers.get("content-type") || "").catch(() => "");
    if (/pdf/i.test(ct)) return pdfViewer(tab.url);
    console.warn("[FT] 无法在此页执行", e);
  }
}
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "ft-page") togglePage(tab);
  else if (info.menuItemId === "ft-pdf") pdfViewer(info.frameUrl || info.pageUrl || tab.url);
  else if (info.menuItemId === "ft-pdf-link") pdfViewer(info.linkUrl);
});

// 大模型批次翻译：输入字串阵列，输出同长度阵列
let biCache;
async function biTranslate(texts, context = "") {
  biCache ??= new LRU(3000);
  const s = await getSettings();
  const out = texts.map((t) => biCache.get(t));
  const todo = texts.map((t, i) => (out[i] == null ? i : -1)).filter((i) => i >= 0);
  if (!todo.length) return out;
  const items = todo.map((i) => texts[i]);
  const sys = `把使用者给的 JSON 字串阵列逐条翻译成自然流畅的繁体中文（台湾用语）。${context ? "背景：" + context + "。" : ""}
专有名词、人名、程式码保留原文。只输出 JSON：{"t":[与输入同样数量与顺序的译文]}，不要其他文字。`;
  let content;
  if (s.provider === "claude" && s.anthropicKey) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": s.anthropicKey, "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true" },
      body: JSON.stringify({ model: s.claudeModel, max_tokens: 8192, thinking: { type: "disabled" }, system: sys, messages: [{ role: "user", content: JSON.stringify(items) }] }),
    });
    if (!r.ok) throw new Error(`Claude API ${r.status}: ${(await r.text()).slice(0, 200)}`);
    content = (await r.json()).content?.map((c) => c.text || "").join("");
  } else {
    if (!s.openaiKey) throw new Error("没有可用的 API Key");
    const body = { model: s.openaiModel, response_format: { type: "json_object" },
      messages: [{ role: "system", content: sys }, { role: "user", content: JSON.stringify(items) }] };
    if (!noEffortModels.has(s.openaiModel) && /^(gpt-[56]|o\d)/.test(s.openaiModel)) body.reasoning_effort = "none";
    const call = (b) => fetch("https://api.openai.com/v1/chat/completions", { method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` }, body: JSON.stringify(b) });
    let r = await call(body);
    if (r.status === 400 && body.reasoning_effort) { noEffortModels.add(s.openaiModel); delete body.reasoning_effort; r = await call(body); }
    if (!r.ok) throw new Error(`OpenAI API ${r.status}: ${(await r.text()).slice(0, 200)}`);
    content = (await r.json()).choices?.[0]?.message?.content;
  }
  const arr = JSON.parse((content || "").match(/\{[\s\S]*\}/)?.[0] || "{}").t;
  if (!Array.isArray(arr) || arr.length !== items.length) throw new Error("大模型译文数量不符");
  todo.forEach((i, k) => { out[i] = String(arr[k] || ""); if (out[i]) biCache.set(texts[i], out[i]); });
  return out;
}

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  if (cmd === "bilingual-page") return togglePage(tab);
  if (cmd !== "translate-selection" || !tab?.id) return;
  chrome.tabs.sendMessage(tab.id, { type: "ft-trigger" }).catch(() => {});
});

// ---------------- 缓存（内存 LRU） ----------------
class LRU {
  constructor(max) { this.max = max; this.m = new Map(); }
  get(k) { if (!this.m.has(k)) return; const v = this.m.get(k); this.m.delete(k); this.m.set(k, v); return v; }
  set(k, v) { this.m.set(k, v); if (this.m.size > this.max) this.m.delete(this.m.keys().next().value); }
}
const enrichCache = new LRU(200);   // text -> events[]
const audioCache = new LRU(100);    // voice|rate|text -> Promise<base64>

// ---------------- LLM Provider ----------------
const SYSTEM_PROMPT = `你是英语学习助手。使用者以繁体中文（台湾用语）为母语，英语程度：{LEVEL}。
针对使用者给的英文段落，只输出 JSON Lines（每行一个 JSON 对象，不要 markdown、不要其他文字），严格按以下顺序：
1. {"type":"translation","text":"<自然流畅的繁体中文翻译>"}
2. {"type":"ipa","standard":"<逐词美式 IPA，词与词之间空格>","linked":"<北美母语者自然语速下的连读 IPA，用 ‿ 标出连读处>"}
3. 每个连音现象一行：{"type":"linking","span":"<原文中的片段，必须与原文完全相同>","ipa":"<该片段连读后的 IPA>","rule":"<现象名称：连读/闪音/腭化/省音/弱读/滑音/同辅音合并/缩读>","note":"<一句繁体中文说明>"}
4. 对此程度可能不认识的单词（含学术词、低频词），每个一行：{"type":"word","word":"<原文形式>","lemma":"<原形>","ipa":"<美式 IPA>","pos":"<词性缩写>","meaning":"<繁中简要释义>","context":"<在本段中的意思，繁中>","example":"<一个新的英文例句>","example_zh":"<例句繁中翻译>"}
5. 对此程度可能不懂的片语/惯用语，每个一行：{"type":"phrase","text":"<片语>","meaning":"<繁中释义>"}
没有生词或片语就省略该类。IPA 用美式发音（rhotic、闪音 ɾ）。`;

const noEffortModels = new Set();
const providers = {
  async *claude(text, s, signal) {
    if (!s.anthropicKey) throw new Error("尚未设定 Anthropic API Key（点扩展图标打开设定）");
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": s.anthropicKey,
        "anthropic-version": "2026-10-21",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model: s.claudeModel,
        max_tokens: 4096,
        stream: true,
        // 速度优先：关闭思考、低 effort（Haiku 5.5 允许）
        thinking: { type: "disabled" },
        output_config: { effort: "low" },
        system: [{ type: "text", text: SYSTEM_PROMPT.replace("{LEVEL}", s.level), cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: text }],
      }),
    });
    if (!res.ok) throw new Error(`Claude API ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith("data:")) continue;
        let ev;
        try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") yield ev.delta.text;
        else if (ev.type === "error") throw new Error(ev.error?.message || "Claude stream error");
      }
    }
  },
  async *openai(text, s, signal) {
    if (!s.openaiKey) throw new Error("尚未设定 OpenAI API Key（点扩展图标打开设定）");
    const m = s.openaiModel;
    // 速度优先：推理模型使用最低推理量
    const effort = noEffortModels.has(m) ? null : /^(gpt-[56]|o\d)/.test(m) ? "none" : null;
    const body = {
      model: m,
      stream: true,
      messages: [
        { role: "system", content: SYSTEM_PROMPT.replace("{LEVEL}", s.level) },
        { role: "user", content: text },
      ],
    };
    if (effort) body.reasoning_effort = effort;
    const call = (b) => fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST", signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` },
      body: JSON.stringify(b),
    });
    let res = await call(body);
    if (res.status === 400 && body.reasoning_effort) { noEffortModels.add(m); delete body.reasoning_effort; res = await call(body); }
    if (!res.ok) throw new Error(`OpenAI API ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith("data:") || line === "data: [DONE]") continue;
        let ev;
        try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        const t = ev.choices?.[0]?.delta?.content;
        if (t) yield t;
      }
    }
  },
};

// 把文字片段流切成 JSON Lines 事件
async function* toEvents(chunks) {
  let buf = "";
  const parse = (line) => {
    line = line.trim();
    if (!line.startsWith("{")) return null;
    try { return JSON.parse(line); } catch { return null; }
  };
  for await (const c of chunks) {
    buf += c;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const ev = parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (ev) yield ev;
    }
  }
  const ev = parse(buf);
  if (ev) yield ev;
}

// ---------------- TTS ----------------
function pickTts(s) {
  if (s.ttsEngine === "auto") return s.openaiKey ? "openai" : s.googleKey ? "google" : "system";
  return s.ttsEngine;
}

const TTS_INSTR = "Speak in a natural General American accent at a relaxed conversational pace, with natural connected speech (linking, flapping, reductions) like a native speaker.";

async function synthOpenAIAudio(text, rate, model, s) {
  const pace = rate < 1 ? "Speak a bit slower than normal, but keep natural connected speech." : "";
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` },
    body: JSON.stringify({
      model,
      modalities: ["text", "audio"],
      audio: { voice: s.openaiVoice, format: "mp3" },
      messages: [
        { role: "system", content: `You are a text-to-speech reader. Read the user's text aloud EXACTLY as written, word for word. Do not add, omit, answer or comment. ${TTS_INSTR} ${pace}` },
        { role: "user", content: text },
      ],
    }),
  });
  if (!res.ok) throw new Error(`OpenAI audio ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()).choices?.[0]?.message?.audio?.data;
  if (!data) throw new Error("OpenAI audio：没有返回音频");
  return data;
}

async function synthOpenAI(text, rate, s) {
  if (s.openaiTtsModel.startsWith("gpt-audio")) return synthOpenAIAudio(text, rate, s.openaiTtsModel, s);
  const res = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` },
    body: JSON.stringify({
      model: s.openaiTtsModel,
      voice: s.openaiVoice,
      input: text,
      response_format: "mp3",
      speed: rate,
      instructions: TTS_INSTR,
    }),
  });
  // 旧 TTS 模型停用（2027-01-06）后自动改用 gpt-audio-1.5
  if (res.status === 404 || res.status === 400) return synthOpenAIAudio(text, rate, "gpt-audio-1.5", s);
  if (!res.ok) throw new Error(`OpenAI TTS ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function synth(text, rate, s) {
  const engine = pickTts(s);
  if (engine === "system") throw new Error("system");
  const key = `${engine}|${engine === "openai" ? s.openaiTtsModel + s.openaiVoice : s.voice}|${rate}|${text}`;
  let p = audioCache.get(key);
  if (!p) {
    p = (async () => {
      const disk = await FTStore.get("audio", key);
      if (disk?.b64) return disk.b64;
      const b64 = await (engine === "openai" ? synthOpenAI(text, rate, s) : synthGoogle(text, rate, s));
      FTStore.put("audio", key, { b64, ts: Date.now() });
      return b64;
    })();
    p.catch(() => audioCache.m.delete(key));
    audioCache.set(key, p);
  }
  return p;
}

async function synthGoogle(text, rate, s) {
  const key = `g|${s.voice}|${rate}|${text}`;
  let p = audioCache.get(key);
  if (!p) {
    p = (async () => {
      const res = await fetch(
        `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(s.googleKey)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: { text },
            voice: { languageCode: "en-US", name: s.voice },
            audioConfig: { audioEncoding: "MP3", speakingRate: rate },
          }),
        }
      );
      if (!res.ok) throw new Error(`Google TTS ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return (await res.json()).audioContent;
    })();
    p.catch(() => audioCache.m.delete(key));
    audioCache.set(key, p);
  }
  return p;
}

let creatingOffscreen;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument?.()) return;
  creatingOffscreen ??= chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["AUDIO_PLAYBACK", "USER_MEDIA"],
    justification: "播放英文朗读音频、跟读录音、常驻本地词典",
  });
  try { await creatingOffscreen; }
  catch (e) { if (!/single offscreen|already/i.test(String(e.message))) throw e; } // 并发建立时另一个已建好
  finally { creatingOffscreen = null; }
}
// 送讯息给 offscreen；它可能被 Chrome 闲置回收（收不到回应），此时重建后再送一次
async function toOffscreen(msg) {
  for (let k = 0; k < 2; k++) {
    await ensureOffscreen();
    try {
      const r = await chrome.runtime.sendMessage({ target: "offscreen", ...msg });
      if (r !== undefined) return r;
    } catch (e) { if (k) throw e; }
    await new Promise((r) => setTimeout(r, 150));
  }
  return undefined;
}

async function stopAudio() {
  chrome.tts.stop();
  if (await chrome.offscreen.hasDocument?.()) chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
}

// ---------------- OpenAI Realtime ----------------
const isRealtime = (s) => pickTts(s) === "openai" && s.openaiTtsModel.startsWith("gpt-realtime");
let ekCache = null; // { value, exp, apiKey }
async function getEphemeralKey(s) {
  const now = Date.now() / 1000;
  if (ekCache && ekCache.apiKey === s.openaiKey && ekCache.exp - now > 60) return ekCache.value;
  const res = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` },
    body: JSON.stringify({
      expires_after: { anchor: "created_at", seconds: 600 },
      session: { type: "realtime", model: s.openaiTtsModel },
    }),
  });
  if (!res.ok) throw new Error(`Realtime client_secrets ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  ekCache = { value: j.value, exp: j.expires_at || now + 600, apiKey: s.openaiKey };
  return j.value;
}
async function realtimeMsg(type, text, rate, s) {
  const base = { type, text, rate, model: s.openaiTtsModel, voice: s.openaiVoice,
    key: `rt|${s.openaiTtsModel}|${s.openaiVoice}|${rate}|${text}` };
  let r = await toOffscreen(base);          // 先试缓存（不需要 key）
  if (r?.needKey) r = await toOffscreen({ ...base, ek: await getEphemeralKey(s) });
  if (!r?.ok) throw new Error(r?.error || "Realtime：offscreen 没有回应");
  return r;
}

async function speak(text, rate) {
  const s = await getSettings();
  await stopAudio();
  const engine = pickTts(s);
  let warn = "";
  if (isRealtime(s)) {
    try {
      await realtimeMsg("rt-speak", text, rate, s);
      return { engine: "openai-realtime" };
    } catch (e) {
      warn = String(e.message || e);
      console.warn("Realtime 失败，改用系统语音", e);
    }
  } else if (engine !== "system") {
    try {
      const b64 = await synth(text, rate, s);
      const r = await toOffscreen({ type: "play", b64 });
      if (!r?.ok) throw new Error(r?.error || "offscreen 播放没有回应");
      return { engine };
    } catch (e) {
      warn = String(e.message || e);
      console.warn("云端 TTS 失败，改用系统语音", e);
    }
  }
  chrome.tts.speak(text, { lang: "en-US", rate });
  return { engine: "system", warn };
}

// ---------------- 跟读评分 ----------------
const EVAL_PROMPT = `你是严格但友善的美式英语发音教练，学生的母语是中文（台湾）。
你会收到：参考文本、参考美式音标、预期的连读方式，以及学生朗读这段文本的录音。
仔细听录音，与北美母语者的自然发音比较，只输出一个 JSON 对象（不要 markdown），格式：
{
 "overall": 0-100 的整数总分,
 "scores": {"accuracy": 0-100 音素准确度, "fluency": 0-100 流畅度, "linking": 0-100 连音自然度, "prosody": 0-100 重音与语调},
 "heard": "你听到学生实际念的英文（逐字）",
 "words": [ {"word":"有问题的单词或片段","expected":"/正确美式 IPA/","heard":"/学生实际发音的 IPA/","tip":"繁体中文的具体纠正方法（舌位、嘴型、气流）"} ],
 "linking": [ {"span":"连音片段","done":true 或 false,"tip":"繁中说明"} ],
 "patterns": [ {"category":"从以下选一个：th, v_w, l_n, r, final_consonant, vowel_length, ae_e, schwa, flap_t, linking, word_stress, sentence_stress, intonation, s_ed_ending, dark_l, nasal, other","tip":"这个系统性问题的繁中练习建议"} ],
 "summary": "两三句繁中总评：做得好的地方与最优先要改的一点",
 "drill": "一个针对最大问题的英文练习句"
}
评分要真实，不要灌水：母语者约 95，明显口音但可懂约 70，难以理解低于 50。
如果录音内容与参考文本明显不同或几乎没有声音，overall 给 0 并在 summary 说明。words 只列真正有问题的，最多 8 个。`;

async function evaluate(text, ref, wavB64) {
  const s = await getSettings();
  if (!s.openaiKey) throw new Error("跟读评分需要 OpenAI API Key（Claude 目前不支持音频输入）");
  const hint = [
    "附上的音频就是学生朗读下面这段参考文本的录音，请直接听这段音频并评分，只输出 JSON。",
    `参考文本：${text}`,
    ref.standard && `参考美式音标：/${ref.standard}/`,
    ref.linked && `预期连读：/${ref.linked}/`,
    ref.linking?.length && `连音点：${ref.linking.map((l) => `${l.span}（${l.rule}）`).join("、")}`,
  ].filter(Boolean).join("\n");
  let last = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` },
      body: JSON.stringify({
        model: s.evalModel,
        modalities: ["text"],
        messages: [
          { role: "system", content: EVAL_PROMPT },
          { role: "user", content: [
            { type: "input_audio", input_audio: { data: wavB64, format: "wav" } },
            { type: "text", text: hint },
          ] },
        ],
      }),
    });
    if (!res.ok) throw new Error(`评分失败 ${res.status}: ${(await res.text()).slice(0, 300)}`);
    last = (await res.json()).choices?.[0]?.message?.content || "";
    const m = last.match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]); } catch {} }
  }
  const e = new Error("模型说没有听到录音：" + last.slice(0, 120));
  e.noAudio = true;
  throw e;
}

// ---------------- 与 content script 通信 ----------------
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "ft") return;
  const ctrl = new AbortController();
  port.onDisconnect.addListener(() => ctrl.abort());
  const post = (m) => { try { port.postMessage(m); } catch {} };

  port.onMessage.addListener(async (msg) => {
    if (msg.type === "warm") {
      ensureOffscreen().catch(() => {});
    } else if (msg.type === "enrich") {
      const text = msg.text;
      const s = await getSettings();
      // 1) 本地分析（离线词典 + 连音规则），通常 < 20 ms
      ensureOffscreen()
        .then(() => chrome.runtime.sendMessage({ target: "offscreen", type: "analyze", text, threshold: +s.vocabThreshold || 8000 }))
        .then((data) => data && post({ type: "local", data }))
        .catch((e) => console.warn("local analyze failed", e));
      if (s.prefetchAudio && isRealtime(s)) realtimeMsg("rt-prefetch", text, 1, s).catch(() => {});
      else if (s.prefetchAudio && pickTts(s) !== "system") synth(text, 1, s).catch(() => {});
      const ckey = `${s.provider}|${s.provider === "openai" ? s.openaiModel : s.claudeModel}|${text}`;
      const cached = enrichCache.get(ckey) || (await FTStore.get("enrich", ckey))?.events;
      if (cached) {
        enrichCache.set(ckey, cached);
        cached.forEach((ev) => post({ type: "event", ev })); post({ type: "done", cached: true }); return; }
      const events = [];
      try {
        for await (const ev of toEvents(providers[s.provider](text, s, ctrl.signal))) {
          events.push(ev);
          post({ type: "event", ev });
        }
        enrichCache.set(ckey, events);
        FTStore.put("enrich", ckey, { events, ts: Date.now() });
        post({ type: "done" });
      } catch (e) {
        if (ctrl.signal.aborted) return;
        const offline = !navigator.onLine || /Failed to fetch|NetworkError/i.test(String(e.message));
        post(offline ? { type: "offline" } : { type: "error", message: String(e.message || e) });
      }
    } else if (msg.type === "rec-start") {
      try {
        const r = await toOffscreen({ type: "rec-start" });
        post({ type: "rec", state: r?.ok ? "recording" : "error", error: r?.error || (r ? undefined : "录音模块没有回应") });
      } catch (e) { post({ type: "rec", state: "error", error: "无法启动录音：" + (e.message || e) }); }
    } else if (msg.type === "rec-stop") {
      const r = await chrome.runtime.sendMessage({ target: "offscreen", type: "rec-stop" }).catch((e) => ({ ok: false, error: String(e.message || e) }));
      if (!r?.ok) return post({ type: "rec", state: "error", error: r?.error || "录音模块没有回应" });
      if (r.seconds < 0.5) return post({ type: "rec", state: "error", error: r.rawSeconds < 0.5
        ? `录音模块没有收到任何音频（录到 ${r.rawSeconds.toFixed(1)} 秒，AudioContext：${r.ctxState}）。请重新载入扩展再试。`
        : r.peak < 0.002
          ? `录到 ${r.rawSeconds.toFixed(1)} 秒但几乎全是静音（峰值 ${r.peak.toFixed(4)}）：Chrome 可能用了错误的麦克风，或 macOS 没允许 Chrome 使用麦克风。`
          : `声音太短（${r.seconds.toFixed(1)} 秒，峰值 ${r.peak.toFixed(3)}），请念完整句再按结束。` });
      post({ type: "rec", state: "scoring" });
      try {
        console.log("[FT] rec", { seconds: r.seconds, raw: r.rawSeconds, peak: r.peak, ctx: r.ctxState, kb: Math.round(r.b64.length * 0.75 / 1024) });
        const result = await evaluate(msg.text, msg.ref || {}, r.b64);
        post({ type: "score", result });
        FTStore.put("attempts", null, { ts: Date.now(), text: msg.text, overall: result.overall, scores: result.scores, patterns: result.patterns || [] });
      } catch (e) {
        const info = ` （录音 ${r.seconds.toFixed(1)} 秒，峰值 ${r.peak?.toFixed(3)}，可按「▶ 我的录音」确认有没有声音）`;
        post({ type: "rec", state: "error", error: String(e.message || e) + (e.noAudio ? info : "") });
      }
    } else if (msg.type === "rec-stop-silent") {
      chrome.runtime.sendMessage({ target: "offscreen", type: "rec-stop" }).catch(() => {});
    } else if (msg.type === "rec-play") {
      toOffscreen({ type: "rec-play" }).catch((e) => console.warn("[ft:bg] rec-play failed", e));
    } else if (msg.type === "speak") {
      try { post({ type: "speaking", ...(await speak(msg.text, msg.rate || 1)) }); }
      catch (e) { post({ type: "error", message: String(e.message || e) }); }
    } else if (msg.type === "stop") {
      stopAudio();
    }
  });
});
