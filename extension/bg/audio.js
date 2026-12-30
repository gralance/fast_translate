// 朗读：TTS 引擎选择、云端合成（OpenAI / Google）、OpenAI Realtime、经 offscreen 播放
/* exported audioCache, ensureOffscreen, resetOffscreen, toOffscreen, pauseAudio, stopAudio, cardPorts, notifyAudioEnded, pickTts, isRealtime, synth, realtimeMsg, speak, handleSpeak */
const audioCache = new FTUtil.LRU(100);     // engine|voice|rate|text -> Promise<base64>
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
  return FTUtil.bytesToBase64(new Uint8Array(await res.arrayBuffer()));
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
// 自我修复：关掉（可能卡住的）offscreen，下次用到时重建；回传是否真的关了
async function resetOffscreen() {
  if (!(await chrome.offscreen.hasDocument?.().catch(() => false))) return false;
  await chrome.offscreen.closeDocument().catch((e) => console.warn(LOG, "close offscreen failed", errText(e)));
  creatingOffscreen = null;
  return true;
}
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
      // offscreen 没回应时不能无限等待（否则卡片所有区块一直转圈）
      const r = await withTimeout(chrome.runtime.sendMessage({ target: "offscreen", ...msg }), OFFSCREEN_TIMEOUT_MS, `offscreen ${msg.type}`);
      if (r !== undefined) return r;
    } catch (e) { console.warn(LOG, "offscreen", msg.type, "attempt", attempt + 1, "failed:", errText(e)); if (attempt) throw e; }
    await new Promise((r) => setTimeout(r, 150));
  }
  return undefined;
}

async function pauseAudio(paused) {
  if (paused) chrome.tts.pause(); else chrome.tts.resume();
  if (await chrome.offscreen.hasDocument?.()) await toOffscreen({ type: paused ? "pause" : "resume" }).catch((e) => console.warn(LOG, "offscreen pause/resume failed", errText(e)));
}
// 播放结束 → 通知所有打开的卡片
const cardPorts = new Set();
const notifyAudioEnded = () => cardPorts.forEach((post) => post({ type: "audio-ended" }));

async function stopAudio() {
  chrome.tts.stop();
  if (await chrome.offscreen.hasDocument?.()) chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch((e) => console.warn(LOG, "offscreen stop failed", errText(e)));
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
  chrome.tts.speak(text, { lang: "en-US", rate, onEvent: (e) => { if (["end", "interrupted", "cancelled", "error"].includes(e.type)) notifyAudioEnded(); } });
  return { engine: "system", warn };
}

async function handleSpeak(msg, post) {
  try { post({ type: "speaking", ...(await speak(msg.text, msg.rate || 1)) }); }
  catch (e) { console.warn(LOG, "speak failed", e); post({ type: "error", message: errText(e) }); }
}

