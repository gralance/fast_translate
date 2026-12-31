/* exported audioCache, ensureOffscreen, resetOffscreen, toOffscreen, pauseAudio, stopAudio, cardPorts, notifyAudioEnded, pickTts, isRealtime, synth, realtimeMsg, speak, handleSpeak */
const audioCache = new FTUtil.LRU(100);
/**
 * Speech engine for the settings.
 * @param {object} s settings
 * @returns {"openai"|"system"}
 */
function pickTts(s) {
  if (s.ttsEngine === "auto" || s.ttsEngine === "openai") return s.openaiKey ? "openai" : "system";
  return "system";
}

const TTS_INSTR =
  "Speak in a natural General American accent at a relaxed conversational pace, with natural connected speech (linking, flapping, reductions) like a native speaker.";
const FALLBACK_AUDIO_MODEL = "gpt-audio-1.5";

async function synthOpenAIAudio(text, rate, model, s) {
  const pace = rate < 1 ? "Speak a bit slower than normal, but keep natural connected speech." : "";
  const res = await openaiPost("chat/completions", s, {
    model,
    modalities: ["text", "audio"],
    audio: { voice: s.openaiVoice, format: "mp3" },
    messages: [
      {
        role: "system",
        content: `You are a text-to-speech reader. Read the user's text aloud EXACTLY as written, word for word. Do not add, omit, answer or comment. ${TTS_INSTR} ${pace}`,
      },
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
  if (res.status === 404 || res.status === 400) return synthOpenAIAudio(text, rate, FALLBACK_AUDIO_MODEL, s);
  if (!res.ok) throw await httpError("OpenAI TTS", res, 200);
  return FTUtil.bytesToBase64(new Uint8Array(await res.arrayBuffer()));
}

/**
 * Synthesizes speech with OpenAI TTS (cached).
 * @param {string} text
 * @param {number} rate
 * @param {object} s settings
 * @returns {Promise<string>} base64 MP3
 */
function synth(text, rate, s) {
  const engine = pickTts(s);
  if (engine === "system") return Promise.reject(new Error("system"));
  const key = `${engine}|${s.openaiTtsModel + s.openaiVoice}|${rate}|${text}`;
  let p = audioCache.get(key);
  if (!p) {
    p = (async () => {
      const disk = await FTStore.get("audio", key);
      if (disk?.b64) return disk.b64;
      const b64 = await synthOpenAI(text, rate, s);
      FTStore.put("audio", key, { b64, ts: Date.now() });
      return b64;
    })();
    p.catch(() => audioCache.delete(key));
    audioCache.set(key, p);
  }
  return p;
}

let creatingOffscreen;
/**
 * Closes the offscreen document if it exists.
 * @returns {Promise<boolean>} whether one was closed
 */
async function resetOffscreen() {
  if (!(await chrome.offscreen.hasDocument?.().catch(() => false))) return false;
  await chrome.offscreen
    .closeDocument()
    .catch((e) => console.warn(LOG, "close offscreen failed", errText(e)));
  creatingOffscreen = null;
  return true;
}
/** Creates the offscreen document (audio, microphone, dictionary) if needed. */
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument?.()) return;
  creatingOffscreen ??= chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["AUDIO_PLAYBACK", "USER_MEDIA"],
    justification: "播放英文朗读音频、跟读录音、常驻本地词典",
  });
  try {
    await creatingOffscreen;
  } catch (e) {
    if (!/single offscreen|already/i.test(errText(e))) throw e;
  } finally {
    creatingOffscreen = null;
  }
}

/**
 * Sends a message to the offscreen document, retrying once.
 * @param {object} msg
 * @returns {Promise<any>} the offscreen reply
 */
async function toOffscreen(msg) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await ensureOffscreen();
    try {
      const r = await withTimeout(
        chrome.runtime.sendMessage({ target: "offscreen", ...msg }),
        OFFSCREEN_TIMEOUT_MS,
        `offscreen ${msg.type}`,
      );
      if (r !== undefined) return r;
    } catch (e) {
      console.warn(LOG, "offscreen", msg.type, "attempt", attempt + 1, "failed:", errText(e));
      if (attempt) throw e;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return undefined;
}

/**
 * Pauses or resumes all speech output.
 * @param {boolean} paused
 */
async function pauseAudio(paused) {
  if (paused) chrome.tts.pause();
  else chrome.tts.resume();
  if (await chrome.offscreen.hasDocument?.())
    await toOffscreen({ type: paused ? "pause" : "resume" }).catch((e) =>
      console.warn(LOG, "offscreen pause/resume failed", errText(e)),
    );
}
const cardPorts = new Set();
/** Tells every open card that playback ended. */
const notifyAudioEnded = () => cardPorts.forEach((post) => post({ type: "audio-ended" }));

/** Stops all speech output. */
async function stopAudio() {
  chrome.tts.stop();
  if (await chrome.offscreen.hasDocument?.())
    chrome.runtime
      .sendMessage({ target: "offscreen", type: "stop" })
      .catch((e) => console.warn(LOG, "offscreen stop failed", errText(e)));
}

/**
 * Tells whether speech uses the OpenAI Realtime API.
 * @param {object} s settings
 * @returns {boolean}
 */
const isRealtime = (s) => pickTts(s) === "openai" && s.openaiTtsModel.startsWith("gpt-realtime");
let ephemeralKey = null;
async function getEphemeralKey(s) {
  const now = Date.now() / 1000;
  if (ephemeralKey && ephemeralKey.apiKey === s.openaiKey && ephemeralKey.exp - now > 60)
    return ephemeralKey.value;
  const res = await openaiPost("realtime/client_secrets", s, {
    expires_after: { anchor: "created_at", seconds: 600 },
    session: { type: "realtime", model: s.openaiTtsModel },
  });
  if (!res.ok) throw await httpError("Realtime client_secrets", res, 200);
  const j = await res.json();
  ephemeralKey = { value: j.value, exp: j.expires_at || now + 600, apiKey: s.openaiKey };
  return j.value;
}

/**
 * Offscreen message for Realtime speech, with an ephemeral key when needed.
 * @param {"rt-speak"|"rt-prefetch"} type
 * @returns {Promise<object>}
 */
async function realtimeMsg(type, text, rate, s) {
  const base = {
    type,
    text,
    rate,
    model: s.openaiTtsModel,
    voice: s.openaiVoice,
    key: `rt|${s.openaiTtsModel}|${s.openaiVoice}|${rate}|${text}`,
  };
  let r = await toOffscreen(base);
  if (r?.needKey) r = await toOffscreen({ ...base, ek: await getEphemeralKey(s) });
  if (!r?.ok) throw new Error(r?.error || "Realtime：offscreen 没有回应");
  return r;
}

/**
 * Speaks text with the configured engine, falling back to system speech.
 * @param {string} text
 * @param {number} rate
 * @returns {Promise<{engine: string, warn?: string}>}
 */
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
  chrome.tts.speak(text, {
    lang: "en-US",
    rate,
    onEvent: (e) => {
      if (["end", "interrupted", "cancelled", "error"].includes(e.type)) notifyAudioEnded();
    },
  });
  return { engine: "system", warn };
}

/**
 * Handles a card's speak request and reports the engine used.
 * @param {{text: string, rate?: number}} msg
 * @param {(m: object) => boolean} post
 */
async function handleSpeak(msg, post) {
  try {
    post({ type: "speaking", ...(await speak(msg.text, msg.rate || 1)) });
  } catch (e) {
    console.warn(LOG, "speak failed", e);
    post({ type: "error", message: errText(e) });
  }
}
