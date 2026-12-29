// FastTranslate background service worker
// 负责：快捷键 / 右键选单、调用大模型（streaming）、TTS、缓存、经 offscreen 播放与录音、跟读评分、每日备份
// 日志前缀 [ft:bg]：在 chrome://extensions → Service Worker 主控台搜寻即可定位
importScripts("lib/util.js", "lib/settings.js", "lib/store.js", "lib/backup.js");

const { LRU, bytesToBase64, splitLines, parseJsonLine, extractJsonObject } = FTUtil;
const LOG = "[ft:bg]";
const errText = (e) => String(e?.message || e);

// =====================================================================
// 设定
// =====================================================================
async function getSettings() {
  const s = { ...FT_DEFAULTS, ...(await chrome.storage.local.get(FT_DEFAULTS)) };
  // 防呆：空值或无效值一律回到默认
  for (const k in FT_DEFAULTS) if (typeof FT_DEFAULTS[k] === "string" && !s[k] && FT_DEFAULTS[k]) s[k] = FT_DEFAULTS[k];
  if (!["openai", "claude"].includes(s.provider)) s.provider = s.openaiKey ? "openai" : "claude";
  return s;
}

// =====================================================================
// 每日自动备份（rolling 3 天）
// =====================================================================
// service worker 每次被唤醒都会执行这里：已有 alarm 就不要重建（重建会把排程往后推）
chrome.alarms.get("ft-backup").then((a) => a || chrome.alarms.create("ft-backup", { periodInMinutes: 60, delayInMinutes: 1 }));
const backupIfDue = () => FTBackup.runIfDue().catch((e) => console.warn(LOG, "backup failed", e));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ft-backup") backupIfDue(); });
chrome.runtime.onStartup.addListener(backupIfDue);

// =====================================================================
// 一次性讯息（设定页、content script、bitrans）
// =====================================================================
// 把 promise 的结果回给 sendMessage 的呼叫端；回传 true 让 Chrome 保留通道
function replyWith(promise, reply, toOk) {
  promise.then((v) => reply({ ok: true, ...toOk(v) }), (e) => reply({ ok: false, error: errText(e) }));
  return true;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  switch (msg?.type) {
    case "backup-now": return replyWith(FTBackup.run(), reply, (stamp) => ({ stamp }));
    case "backup-restore": return replyWith(FTBackup.restore(msg.data), reply, () => ({}));
    case "bi-translate": return replyWith(biTranslate(msg.texts, msg.context), reply, (out) => ({ out }));
    case "ft-warm": ensureOffscreen().catch((e) => console.warn(LOG, "warm offscreen failed", e)); return;
  }
});

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

// =====================================================================
// 双语对照：右键选单 / 快捷键
// =====================================================================
const isPdfUrl = (u) => /\.pdf($|[?#])/i.test(u || "");
const openPdfViewer = (u) => chrome.tabs.create({ url: chrome.runtime.getURL("pdf.html") + "?file=" + encodeURIComponent(u) });

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "ft-page", title: "FastTranslate：整页双语对照（开 / 关）", contexts: ["page", "selection", "frame"] });
    chrome.contextMenus.create({ id: "ft-pdf", title: "FastTranslate：PDF 双语对照", contexts: ["page", "frame"], documentUrlPatterns: ["*://*/*.pdf", "*://*/*.pdf?*", "file:///*.pdf", "file:///*.PDF", "*://*/*.PDF"] });
    chrome.contextMenus.create({ id: "ft-pdf-link", title: "FastTranslate：用双语对照打开这个 PDF", contexts: ["link"], targetUrlPatterns: ["*://*/*.pdf", "*://*/*.pdf?*", "*://*/*.PDF"] });
  });
});

async function toggleBilingualPage(tab) {
  if (!tab?.id) return;
  if (isPdfUrl(tab.url)) return openPdfViewer(tab.url);
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["lib/bitrans.js", "page.js"] });
  } catch (e) {
    // 可能是 Chrome 内建 PDF 检视器（网址不以 .pdf 结尾）
    const ct = await fetch(tab.url, { method: "HEAD" }).then((r) => r.headers.get("content-type") || "").catch(() => "");
    if (/pdf/i.test(ct)) return openPdfViewer(tab.url);
    console.warn(LOG, "cannot inject bilingual page script", tab.url, e);
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "ft-page") toggleBilingualPage(tab);
  else if (info.menuItemId === "ft-pdf") openPdfViewer(info.frameUrl || info.pageUrl || tab.url);
  else if (info.menuItemId === "ft-pdf-link") openPdfViewer(info.linkUrl);
});

chrome.commands.onCommand.addListener((cmd, tab) => {
  if (cmd === "bilingual-page") return toggleBilingualPage(tab);
  if (cmd !== "translate-selection" || !tab?.id) return;
  chrome.tabs.sendMessage(tab.id, { type: "ft-trigger" }).catch(() => {}); // 该页没有 content script（如 chrome://）
});

// =====================================================================
// 大模型 HTTP 呼叫（共用）
// =====================================================================
const ANTHROPIC_VERSION = "2026-10-21";
const noEffortModels = new Set(); // 不接受 reasoning_effort 的 OpenAI 模型（400 后记住）
const supportsEffort = (model) => !noEffortModels.has(model) && /^(gpt-[56]|o\d)/.test(model);

async function httpError(label, res, max = 300) {
  return new Error(`${label} ${res.status}: ${(await res.text()).slice(0, max)}`);
}

function claudeFetch(s, body, signal) {
  return fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      "x-api-key": s.anthropicKey,
      "anthropic-version": ANTHROPIC_VERSION,
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(body),
  });
}

function openaiPost(path, s, body, signal) {
  return fetch(`https://api.openai.com/v1/${path}`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${s.openaiKey}` },
    body: JSON.stringify(body),
  });
}

// chat/completions；速度优先：推理模型送 reasoning_effort=none，模型不支持（400）就记住并重送
async function openaiChat(s, body, signal) {
  if (supportsEffort(body.model)) body = { ...body, reasoning_effort: "none" };
  let res = await openaiPost("chat/completions", s, body, signal);
  if (res.status === 400 && body.reasoning_effort) {
    noEffortModels.add(body.model);
    const { reasoning_effort, ...rest } = body;
    res = await openaiPost("chat/completions", s, rest, signal);
  }
  if (!res.ok) throw await httpError("OpenAI API", res);
  return res;
}

// 读取 Server-Sent Events，逐个产出 data: 后的 JSON
async function* readSSE(res) {
  const dec = new TextDecoder();
  async function* text() {
    const reader = res.body.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      yield dec.decode(value, { stream: true });
    }
  }
  for await (const raw of splitLines(text())) {
    const line = raw.trim();
    if (!line.startsWith("data:") || line === "data: [DONE]") continue;
    try { yield JSON.parse(line.slice(5)); } catch { /* 不完整或非 JSON：略过 */ }
  }
}

// =====================================================================
// 双语对照：大模型批次翻译（输入字串阵列，输出同长度阵列）
// =====================================================================
let biCache;
function biSystemPrompt(context) {
  return `把使用者给的 JSON 字串阵列逐条翻译成自然流畅的繁体中文（台湾用语）。${context ? "背景：" + context + "。" : ""}
专有名词、人名、程式码保留原文。只输出 JSON：{"t":[与输入同样数量与顺序的译文]}，不要其他文字。`;
}

async function biTranslateViaLLM(s, items, context) {
  const sys = biSystemPrompt(context);
  const user = JSON.stringify(items);
  if (s.provider === "claude" && s.anthropicKey) {
    const res = await claudeFetch(s, { model: s.claudeModel, max_tokens: 8192, thinking: { type: "disabled" }, system: sys, messages: [{ role: "user", content: user }] });
    if (!res.ok) throw await httpError("Claude API", res, 200);
    return (await res.json()).content?.map((c) => c.text || "").join("");
  }
  if (!s.openaiKey) throw new Error("没有可用的 API Key");
  const res = await openaiChat(s, { model: s.openaiModel, response_format: { type: "json_object" },
    messages: [{ role: "system", content: sys }, { role: "user", content: user }] });
  return (await res.json()).choices?.[0]?.message?.content;
}

async function biTranslate(texts, context = "") {
  biCache ??= new LRU(3000);
  const out = texts.map((t) => biCache.get(t));
  const todo = texts.map((_, i) => i).filter((i) => out[i] == null);
  if (!todo.length) return out;
  const items = todo.map((i) => texts[i]);
  const content = await biTranslateViaLLM(await getSettings(), items, context);
  const arr = extractJsonObject(content)?.t;
  if (!Array.isArray(arr) || arr.length !== items.length) throw new Error("大模型译文数量不符");
  todo.forEach((i, k) => { out[i] = String(arr[k] || ""); if (out[i]) biCache.set(texts[i], out[i]); });
  return out;
}

// =====================================================================
// 划词卡片：大模型分析（翻译、IPA、连音、生词、片语），JSON Lines 串流
// =====================================================================
const enrichCache = new LRU(200);   // provider|model|text -> events[]
const audioCache = new LRU(100);    // engine|voice|rate|text -> Promise<base64>

const SYSTEM_PROMPT = `你是英语学习助手。使用者以繁体中文（台湾用语）为母语，英语程度：{LEVEL}。
针对使用者给的英文段落，只输出 JSON Lines（每行一个 JSON 对象，不要 markdown、不要其他文字），严格按以下顺序：
1. {"type":"translation","text":"<自然流畅的繁体中文翻译>"}
2. {"type":"ipa","standard":"<逐词美式 IPA，词与词之间空格>","linked":"<北美母语者自然语速下的连读 IPA，用 ‿ 标出连读处>"}
3. 每个连音现象一行：{"type":"linking","span":"<原文中的片段，必须与原文完全相同>","ipa":"<该片段连读后的 IPA>","rule":"<现象名称：连读/闪音/腭化/省音/弱读/滑音/同辅音合并/缩读>","note":"<一句繁体中文说明>"}
4. 对此程度可能不认识的单词（含学术词、低频词），每个一行：{"type":"word","word":"<原文形式>","lemma":"<原形>","ipa":"<美式 IPA>","pos":"<词性缩写>","meaning":"<繁中简要释义>","context":"<在本段中的意思，繁中>","example":"<一个新的英文例句>","example_zh":"<例句繁中翻译>"}
5. 对此程度可能不懂的片语/惯用语，每个一行：{"type":"phrase","text":"<片语>","meaning":"<繁中释义>"}
没有生词或片语就省略该类。IPA 用美式发音（rhotic、闪音 ɾ）。`;
const systemPromptFor = (s) => SYSTEM_PROMPT.replace("{LEVEL}", s.level);

// 每个 provider 是 async generator：产出模型输出的文字片段
const providers = {
  async *claude(text, s, signal) {
    if (!s.anthropicKey) throw new Error("尚未设定 Anthropic API Key（点扩展图标打开设定）");
    const res = await claudeFetch(s, {
      model: s.claudeModel,
      max_tokens: 4096,
      stream: true,
      // 速度优先：关闭思考、低 effort（Haiku 5.5 允许）
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      system: [{ type: "text", text: systemPromptFor(s), cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: text }],
    }, signal);
    if (!res.ok) throw await httpError("Claude API", res);
    for await (const ev of readSSE(res)) {
      if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") yield ev.delta.text;
      else if (ev.type === "error") throw new Error(ev.error?.message || "Claude stream error");
    }
  },
  async *openai(text, s, signal) {
    if (!s.openaiKey) throw new Error("尚未设定 OpenAI API Key（点扩展图标打开设定）");
    const res = await openaiChat(s, {
      model: s.openaiModel,
      stream: true,
      messages: [
        { role: "system", content: systemPromptFor(s) },
        { role: "user", content: text },
      ],
    }, signal);
    for await (const ev of readSSE(res)) {
      const t = ev.choices?.[0]?.delta?.content;
      if (t) yield t;
    }
  },
};

// 把文字片段流切成 JSON Lines 事件
async function* toEvents(chunks) {
  for await (const line of splitLines(chunks)) {
    const ev = parseJsonLine(line);
    if (ev) yield ev;
  }
}

const enrichCacheKey = (s, text) => `${s.provider}|${s.provider === "openai" ? s.openaiModel : s.claudeModel}|${text}`;
const isOfflineError = (e) => !navigator.onLine || /Failed to fetch|NetworkError/i.test(errText(e));

// 本地分析（离线词典 + 连音规则），通常 < 20 ms；只当 AI 失败时的后备
function runLocalAnalysis(text, s, post) {
  toOffscreen({ type: "analyze", text, threshold: +s.vocabThreshold || 8000 })
    .then((data) => data && post({ type: "local", data }))
    .catch((e) => console.warn(LOG, "local analyze failed", e));
}

function prefetchAudio(text, s) {
  if (!s.prefetchAudio) return;
  if (isRealtime(s)) realtimeMsg("rt-prefetch", text, 1, s).catch((e) => console.warn(LOG, "realtime prefetch failed", errText(e)));
  else if (pickTts(s) !== "system") synth(text, 1, s).catch((e) => console.warn(LOG, "tts prefetch failed", errText(e)));
}

async function handleEnrich(text, post, signal) {
  const s = await getSettings();
  runLocalAnalysis(text, s, post);
  prefetchAudio(text, s);

  const ckey = enrichCacheKey(s, text);
  const cached = enrichCache.get(ckey) || (await FTStore.get("enrich", ckey))?.events;
  if (cached) {
    enrichCache.set(ckey, cached);
    cached.forEach((ev) => post({ type: "event", ev }));
    post({ type: "done", cached: true });
    return;
  }
  const events = [];
  try {
    for await (const ev of toEvents(providers[s.provider](text, s, signal))) {
      events.push(ev);
      post({ type: "event", ev });
    }
    enrichCache.set(ckey, events);
    FTStore.put("enrich", ckey, { events, ts: Date.now() });
    post({ type: "done" });
  } catch (e) {
    if (signal.aborted) return; // 卡片已关闭
    console.warn(LOG, "enrich failed", s.provider, e);
    post(isOfflineError(e) ? { type: "offline" } : { type: "error", message: errText(e) });
  }
}

// =====================================================================
// TTS
// =====================================================================
function pickTts(s) {
  if (s.ttsEngine === "auto") return s.openaiKey ? "openai" : s.googleKey ? "google" : "system";
  return s.ttsEngine;
}

const TTS_INSTR = "Speak in a natural General American accent at a relaxed conversational pace, with natural connected speech (linking, flapping, reductions) like a native speaker.";
const FALLBACK_AUDIO_MODEL = "gpt-audio-1.5";

async function synthOpenAIAudio(text, rate, model, s) {
  const pace = rate < 1 ? "Speak a bit slower than normal, but keep natural connected speech." : "";
  const res = await openaiPost("chat/completions", s, {
    model,
    modalities: ["text", "audio"],
    audio: { voice: s.openaiVoice, format: "mp3" },
    messages: [
      { role: "system", content: `You are a text-to-speech reader. Read the user's text aloud EXACTLY as written, word for word. Do not add, omit, answer or comment. ${TTS_INSTR} ${pace}` },
      { role: "user", content: text },
    ],
  });
  if (!res.ok) throw await httpError("OpenAI audio", res, 200);
  const data = (await res.json()).choices?.[0]?.message?.audio?.data;
  if (!data) throw new Error("OpenAI audio：没有返回音频");
  return data;
}

async function synthOpenAI(text, rate, s) {
  if (s.openaiTtsModel.startsWith("gpt-audio")) return synthOpenAIAudio(text, rate, s.openaiTtsModel, s);
  const res = await openaiPost("audio/speech", s, {
    model: s.openaiTtsModel,
    voice: s.openaiVoice,
    input: text,
    response_format: "mp3",
    speed: rate,
    instructions: TTS_INSTR,
  });
  // 旧 TTS 模型停用（2027-01-06）后自动改用 gpt-audio
  if (res.status === 404 || res.status === 400) return synthOpenAIAudio(text, rate, FALLBACK_AUDIO_MODEL, s);
  if (!res.ok) throw await httpError("OpenAI TTS", res, 200);
  return bytesToBase64(new Uint8Array(await res.arrayBuffer()));
}

async function synthGoogle(text, rate, s) {
  const res = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(s.googleKey)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: "en-US", name: s.voice },
      audioConfig: { audioEncoding: "MP3", speakingRate: rate },
    }),
  });
  if (!res.ok) throw await httpError("Google TTS", res, 200);
  return (await res.json()).audioContent;
}

// 云端 TTS → base64 MP3；内存缓存 promise（并发同句只打一次 API），并持久存到 IndexedDB
function synth(text, rate, s) {
  const engine = pickTts(s);
  if (engine === "system") return Promise.reject(new Error("system"));
  const voice = engine === "openai" ? s.openaiTtsModel + s.openaiVoice : s.voice;
  const key = `${engine}|${voice}|${rate}|${text}`;
  let p = audioCache.get(key);
  if (!p) {
    p = (async () => {
      const disk = await FTStore.get("audio", key);
      if (disk?.b64) return disk.b64;
      const b64 = await (engine === "openai" ? synthOpenAI(text, rate, s) : synthGoogle(text, rate, s));
      FTStore.put("audio", key, { b64, ts: Date.now() });
      return b64;
    })();
    p.catch(() => audioCache.delete(key)); // 失败不缓存
    audioCache.set(key, p);
  }
  return p;
}

// =====================================================================
// Offscreen 文件（播放、录音、本地词典）
// =====================================================================
let creatingOffscreen;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument?.()) return;
  creatingOffscreen ??= chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["AUDIO_PLAYBACK", "USER_MEDIA"],
    justification: "播放英文朗读音频、跟读录音、常驻本地词典",
  });
  try { await creatingOffscreen; }
  catch (e) { if (!/single offscreen|already/i.test(errText(e))) throw e; } // 并发建立时另一个已建好
  finally { creatingOffscreen = null; }
}

// 送讯息给 offscreen；它可能被 Chrome 闲置回收（收不到回应），此时重建后再送一次
async function toOffscreen(msg) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await ensureOffscreen();
    try {
      const r = await chrome.runtime.sendMessage({ target: "offscreen", ...msg });
      if (r !== undefined) return r;
    } catch (e) { if (attempt) throw e; }
    await new Promise((r) => setTimeout(r, 150));
  }
  return undefined;
}

async function stopAudio() {
  chrome.tts.stop();
  if (await chrome.offscreen.hasDocument?.()) chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
}

// =====================================================================
// OpenAI Realtime（offscreen 以 WebSocket 串流 PCM；这里只发临时金钥）
// =====================================================================
const isRealtime = (s) => pickTts(s) === "openai" && s.openaiTtsModel.startsWith("gpt-realtime");
let ephemeralKey = null; // { value, exp, apiKey }
async function getEphemeralKey(s) {
  const now = Date.now() / 1000;
  if (ephemeralKey && ephemeralKey.apiKey === s.openaiKey && ephemeralKey.exp - now > 60) return ephemeralKey.value;
  const res = await openaiPost("realtime/client_secrets", s, {
    expires_after: { anchor: "created_at", seconds: 600 },
    session: { type: "realtime", model: s.openaiTtsModel },
  });
  if (!res.ok) throw await httpError("Realtime client_secrets", res, 200);
  const j = await res.json();
  ephemeralKey = { value: j.value, exp: j.expires_at || now + 600, apiKey: s.openaiKey };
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

// 朗读：Realtime / 云端 MP3，失败一律退回 Chrome 系统语音（并带回 warn 给卡片显示）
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
      warn = errText(e);
      console.warn(LOG, "realtime TTS failed, using system voice", e);
    }
  } else if (engine !== "system") {
    try {
      const b64 = await synth(text, rate, s);
      const r = await toOffscreen({ type: "play", b64 });
      if (!r?.ok) throw new Error(r?.error || "offscreen 播放没有回应");
      return { engine };
    } catch (e) {
      warn = errText(e);
      console.warn(LOG, "cloud TTS failed, using system voice", e);
    }
  }
  chrome.tts.speak(text, { lang: "en-US", rate });
  return { engine: "system", warn };
}

// =====================================================================
// 跟读评分
// =====================================================================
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

function evalHint(text, ref) {
  return [
    "附上的音频就是学生朗读下面这段参考文本的录音，请直接听这段音频并评分，只输出 JSON。",
    `参考文本：${text}`,
    ref.standard && `参考美式音标：/${ref.standard}/`,
    ref.linked && `预期连读：/${ref.linked}/`,
    ref.linking?.length && `连音点：${ref.linking.map((l) => `${l.span}（${l.rule}）`).join("、")}`,
  ].filter(Boolean).join("\n");
}

async function evaluate(text, ref, wavB64) {
  const s = await getSettings();
  if (!s.openaiKey) throw new Error("跟读评分需要 OpenAI API Key（Claude 目前不支持音频输入）");
  const body = {
    model: s.evalModel,
    modalities: ["text"],
    messages: [
      { role: "system", content: EVAL_PROMPT },
      { role: "user", content: [
        { type: "input_audio", input_audio: { data: wavB64, format: "wav" } },
        { type: "text", text: evalHint(text, ref) },
      ] },
    ],
  };
  // 音频模型偶尔回「没听到录音」之类的纯文字：再试一次
  let last = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await openaiPost("chat/completions", s, body);
    if (!res.ok) throw await httpError("评分失败", res);
    last = (await res.json()).choices?.[0]?.message?.content || "";
    const result = extractJsonObject(last);
    if (result) return result;
  }
  throw Object.assign(new Error("模型说没有听到录音：" + last.slice(0, 120)), { noAudio: true });
}

// rec-stop 的结果太短 / 静音时，给使用者看的诊断讯息；可用则回 null
function recordingProblem(r) {
  if (r.seconds >= 0.5) return null;
  if (r.rawSeconds < 0.5) return `录音模块没有收到任何音频（录到 ${r.rawSeconds.toFixed(1)} 秒，AudioContext：${r.ctxState}）。请重新载入扩展再试。`;
  if (r.peak < 0.002) return `录到 ${r.rawSeconds.toFixed(1)} 秒但几乎全是静音（峰值 ${r.peak.toFixed(4)}）：Chrome 可能用了错误的麦克风，或 macOS 没允许 Chrome 使用麦克风。`;
  return `声音太短（${r.seconds.toFixed(1)} 秒，峰值 ${r.peak.toFixed(3)}），请念完整句再按结束。`;
}

async function handleRecStart(post) {
  try {
    const r = await toOffscreen({ type: "rec-start" });
    post({ type: "rec", state: r?.ok ? "recording" : "error", error: r?.error || (r ? undefined : "录音模块没有回应") });
  } catch (e) {
    console.warn(LOG, "rec-start failed", e);
    post({ type: "rec", state: "error", error: "无法启动录音：" + errText(e) });
  }
}

async function handleRecStop(msg, post) {
  const r = await chrome.runtime.sendMessage({ target: "offscreen", type: "rec-stop" }).catch((e) => ({ ok: false, error: errText(e) }));
  if (!r?.ok) return post({ type: "rec", state: "error", error: r?.error || "录音模块没有回应" });
  const problem = recordingProblem(r);
  if (problem) return post({ type: "rec", state: "error", error: problem });
  post({ type: "rec", state: "scoring" });
  try {
    console.log(LOG, "rec", { seconds: r.seconds, raw: r.rawSeconds, peak: r.peak, ctx: r.ctxState, kb: Math.round(r.b64.length * 0.75 / 1024) });
    const result = await evaluate(msg.text, msg.ref || {}, r.b64);
    post({ type: "score", result });
    FTStore.put("attempts", null, { ts: Date.now(), text: msg.text, overall: result.overall, scores: result.scores, patterns: result.patterns || [] });
  } catch (e) {
    console.warn(LOG, "evaluate failed", e);
    const info = ` （录音 ${r.seconds.toFixed(1)} 秒，峰值 ${r.peak?.toFixed(3)}，可按「▶ 我的录音」确认有没有声音）`;
    post({ type: "rec", state: "error", error: errText(e) + (e.noAudio ? info : "") });
  }
}

async function handleSpeak(msg, post) {
  try { post({ type: "speaking", ...(await speak(msg.text, msg.rate || 1)) }); }
  catch (e) { console.warn(LOG, "speak failed", e); post({ type: "error", message: errText(e) }); }
}

// =====================================================================
// 与 content script / 设定页的长连线（port "ft"）：一张卡片一条连线
// =====================================================================
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "ft") return;
  const ctrl = new AbortController();
  port.onDisconnect.addListener(() => ctrl.abort()); // 卡片关闭：中止进行中的大模型请求
  const post = (m) => { try { port.postMessage(m); } catch { /* 连线已断 */ } };

  const handlers = {
    warm: () => ensureOffscreen(),
    enrich: (msg) => handleEnrich(msg.text, post, ctrl.signal),
    "rec-start": () => handleRecStart(post),
    "rec-stop": (msg) => handleRecStop(msg, post),
    "rec-stop-silent": () => chrome.runtime.sendMessage({ target: "offscreen", type: "rec-stop" }),
    "rec-play": () => toOffscreen({ type: "rec-play" }),
    speak: (msg) => handleSpeak(msg, post),
    stop: () => stopAudio(),
  };

  port.onMessage.addListener((msg) => {
    const handler = handlers[msg?.type];
    if (!handler) return console.warn(LOG, "unknown port message", msg?.type);
    Promise.resolve()
      .then(() => handler(msg))
      .catch((e) => console.warn(LOG, `port "${msg.type}" failed`, e));
  });
});
