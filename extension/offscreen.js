const DICT_URL = chrome.runtime.getURL("data/dict.json");
const dictReady = FTPhon.load(DICT_URL, chrome.runtime.getURL("data/cmu-extra.json"));

let mp3 = null;
let ctx = null;
let sources = [];
let nextTime = 0;
let playToken = 0;

const rtCache = new Map();

function stopAll() {
  playToken++;
  if (mp3) {
    mp3.pause();
    mp3 = null;
  }
  for (const s of sources)
    try {
      s.stop();
    } catch {}
  sources = [];
  nextTime = 0;
}

const audioEnded = () => chrome.runtime.sendMessage({ type: "ft-audio-ended" }).catch(() => {});

function audioCtx() {
  if (!ctx) ctx = new AudioContext({ sampleRate: 24000 });
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

function schedule(f32, rate = 24000) {
  const c = audioCtx();
  const buf = c.createBuffer(1, f32.length, rate);
  buf.copyToChannel(f32, 0);
  const src = c.createBufferSource();
  src.buffer = buf;
  src.connect(c.destination);
  const t = Math.max(nextTime, c.currentTime + 0.03);
  src.start(t);
  nextTime = t + buf.duration;
  sources.push(src);
  src.onended = () => {
    sources = sources.filter((x) => x !== src);
    if (!sources.length) audioEnded();
  };
}

function pcm16ToF32(b64) {
  const bin = atob(b64);
  const n = bin.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 32768;
  }
  return out;
}
const concatF32 = (arr) => {
  const out = new Float32Array(arr.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arr) {
    out.set(a, o);
    o += a.length;
  }
  return out;
};
const f32ToI16 = (f) => {
  const o = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) o[i] = Math.max(-1, Math.min(1, f[i])) * 0x7fff;
  return o;
};
const i16ToF32 = (i) => {
  const o = new Float32Array(i.length);
  for (let k = 0; k < i.length; k++) o[k] = i[k] / 32768;
  return o;
};

const READER_INSTR =
  "You are a text-to-speech reader, not an assistant. Read the user's text aloud EXACTLY as written, word for word, " +
  "with nothing added, omitted, answered or commented. Use a natural General American accent at a relaxed conversational pace, " +
  "with natural connected speech (linking, flapping, reductions) like a native speaker.";

const realtimeSetup = (text, voice, rate) => [
  {
    type: "session.update",
    session: {
      type: "realtime",
      output_modalities: ["audio"],
      instructions: READER_INSTR,
      audio: {
        input: { turn_detection: null },
        output: { format: { type: "audio/pcm", rate: 24000 }, voice, speed: rate },
      },
    },
  },
  {
    type: "conversation.item.create",
    item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
  },
  { type: "response.create", response: { output_modalities: ["audio"], instructions: READER_INSTR } },
];

const parseJson = (data) => {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
};

function realtimeEventAction(ev) {
  if (ev.type === "response.output_audio.delta" && ev.delta) return { chunk: ev.delta };
  if (ev.type === "response.done") {
    const status = ev.response?.status;
    return status && status !== "completed" ? { error: `Realtime 回应状态：${status}` } : { done: true };
  }
  if (ev.type === "error")
    return { error: `Realtime 错误：${ev.error?.message || ev.error?.code || "unknown"}` };
  return null;
}

function newRealtimeEntry(key) {
  const entry = { chunks: [], done: false, error: null, listeners: new Set() };
  rtCache.set(key, entry);
  if (rtCache.size > 60) rtCache.delete(rtCache.keys().next().value);
  return entry;
}

function realtimeFetch({ key, text, rate, model, voice, ek }) {
  const entry = newRealtimeEntry(key);
  const emit = () => entry.listeners.forEach((f) => f());
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`, [
    "realtime",
    "openai-insecure-api-key." + ek,
  ]);
  let timer = 0;
  const fail = (msg) => {
    clearTimeout(timer);
    if (entry.done) return;
    Object.assign(entry, { error: msg, done: true });
    rtCache.delete(key);
    emit();
    try {
      ws.close();
    } catch {}
  };
  const finish = () => {
    clearTimeout(timer);
    entry.done = true;
    emit();
    ws.close();
    FTStore.put("audio", key, { pcm: f32ToI16(concatF32(entry.chunks)).buffer, ts: Date.now() });
  };
  timer = setTimeout(() => fail("Realtime 超时"), 30000);
  ws.onopen = () => realtimeSetup(text, voice, rate).forEach((m) => ws.send(JSON.stringify(m)));
  ws.onmessage = (e) => {
    const act = realtimeEventAction(parseJson(e.data) || {});
    if (act?.chunk) {
      entry.chunks.push(pcm16ToF32(act.chunk));
      emit();
    } else if (act?.error) fail(act.error);
    else if (act?.done) finish();
  };
  ws.onerror = () => fail("Realtime 连线失败（请检查 OpenAI Key 与模型名称，或目前离线）");
  ws.onclose = () => fail("Realtime 连线中断");
  return entry;
}

async function fromDisk(key) {
  const rec = await FTStore.get("audio", key);
  if (!rec?.pcm) return null;
  const entry = {
    chunks: [i16ToF32(new Int16Array(rec.pcm))],
    done: true,
    error: null,
    listeners: new Set(),
  };
  rtCache.set(key, entry);
  return entry;
}

function playEntry(entry) {
  stopAll();
  const token = playToken;
  let idx = 0;
  return new Promise((resolve) => {
    let started = false;
    const pump = () => {
      if (token !== playToken) {
        entry.listeners.delete(pump);
        return resolve({ ok: true, stopped: true });
      }
      while (idx < entry.chunks.length) schedule(entry.chunks[idx++]);
      if (!started && idx > 0) {
        started = true;
        resolve({ ok: true });
      }
      if (entry.error && !started) {
        entry.listeners.delete(pump);
        resolve({ ok: false, error: entry.error });
      }
      if (entry.done) {
        entry.listeners.delete(pump);
        if (!started) resolve({ ok: false, error: entry.error || "Realtime 没有返回音频" });
      }
    };
    entry.listeners.add(pump);
    pump();
  });
}

let rec = null;
let recStarting = null;
let lastRec = null,
  lastRate = 16000;
const REC_RATE = 16000;

function startRec() {
  if (rec) return Promise.resolve();
  recStarting ??= openRecorder().finally(() => {
    recStarting = null;
  });
  return recStarting;
}

async function openRecorder() {
  stopAll();
  const base = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const isBuiltIn = (d) =>
    d.kind === "audioinput" &&
    d.deviceId !== "default" &&
    d.deviceId !== "communications" &&
    /MacBook|Built-in|内建|內建/i.test(d.label);
  let devs = await navigator.mediaDevices.enumerateDevices();
  if (devs.every((d) => !d.label)) {
    (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop());
    devs = await navigator.mediaDevices.enumerateDevices();
  }
  const mic = devs.find(isBuiltIn);
  if (!mic) throw Object.assign(new Error("找不到 MacBook 内建麦克风"), { name: "BuiltInMissing" });
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { ...base, deviceId: { exact: mic.deviceId } },
  });
  let c;
  try {
    c = new AudioContext({ sampleRate: REC_RATE });
    const src = c.createMediaStreamSource(stream);
    const proc = c.createScriptProcessor(4096, 1, 1);
    const bufs = [];
    proc.onaudioprocess = (e) => bufs.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    src.connect(proc);
    proc.connect(c.destination);
    if (c.state !== "running")
      await c.resume().catch((e) => console.warn("[ft:offscreen] rec AudioContext resume failed", e));
    rec = { rate: c.sampleRate, stream, c, proc, bufs, timer: setTimeout(() => stopRec(), 60000) };
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    c?.close().catch(() => {});
    throw e;
  }
}

function wavB64(f32, rate) {
  const i16 = f32ToI16(f32);
  const buf = new ArrayBuffer(44 + i16.length * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + i16.length * 2, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, i16.length * 2, true);
  new Int16Array(buf, 44).set(i16);
  return FTUtil.bytesToBase64(new Uint8Array(buf));
}

function stopRec() {
  if (!rec) return null;
  clearTimeout(rec.timer);
  rec.proc.disconnect();
  rec.stream.getTracks().forEach((t) => t.stop());
  rec.c.close();
  const ctxState = rec.c.state,
    rate = rec.rate || REC_RATE;
  let f = concatF32(rec.bufs);
  rec = null;
  const rawSeconds = f.length / rate;
  let peak = 0;
  for (let i = 0; i < f.length; i++) peak = Math.max(peak, Math.abs(f[i]));
  const th = Math.min(0.015, peak * 0.1);
  let a = 0,
    b = f.length - 1;
  while (a < f.length && Math.abs(f[a]) < th) a++;
  while (b > a && Math.abs(f[b]) < th) b--;
  f = f.slice(Math.max(0, a - rate / 10), Math.min(f.length, b + rate / 5));
  lastRec = f;
  lastRate = rate;
  return { b64: wavB64(f, rate), seconds: f.length / rate, rawSeconds, peak, ctxState };
}

const MIC_ERRORS = {
  NotAllowedError: "MIC_DENIED",
  NotFoundError: "找不到麦克风：请确认已接上麦克风或耳机",
  NotReadableError: "麦克风被其他程序占用（例如 Zoom、FaceTime、课堂逐字稿），请先关闭再试",
  OverconstrainedError: "选择的麦克风已不存在，请到 Chrome 设定选择其他麦克风",
  AbortError: "麦克风启动被中断，请再按一次",
  BuiltInMissing: "找不到 MacBook 内建麦克风（只允许使用内建麦克风）",
};

const OK = { ok: true };

async function playMp3(b64) {
  stopAll();
  mp3 = new Audio("data:audio/mp3;base64," + b64);
  mp3.onended = audioEnded;
  try {
    await mp3.play();
    return OK;
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function realtimeSpeak(msg) {
  let entry = rtCache.get(msg.key) || (await fromDisk(msg.key));
  if (!entry) {
    if (!msg.ek) return { ok: false, needKey: true };
    entry = realtimeFetch(msg);
  }
  return msg.type === "rt-prefetch" ? OK : playEntry(entry);
}

async function recStart() {
  try {
    await startRec();
    return OK;
  } catch (e) {
    rec = null;
    return { ok: false, error: MIC_ERRORS[e.name] || `${e.name || "Error"}：${e.message || e}` };
  }
}

function recPlay() {
  if (!lastRec) return { ok: false, error: "还没有录音" };
  stopAll();
  schedule(lastRec, lastRate);
  return OK;
}

async function pausePlayback() {
  mp3?.pause();
  if (ctx?.state === "running") await ctx.suspend();
  return OK;
}

async function resumePlayback() {
  if (mp3 && mp3.paused && !mp3.ended)
    await mp3.play().catch((e) => console.warn("[ft:offscreen] resume mp3 failed", e));
  if (ctx?.state === "suspended") await ctx.resume();
  return OK;
}

const offscreenHandlers = {
  analyze: async (msg) => {
    await dictReady;
    return FTPhon.analyze(msg.text, { threshold: msg.threshold });
  },
  lookup: async (msg) => {
    await dictReady;
    return FTPhon.lookup(msg.word);
  },
  play: (msg) => playMp3(msg.b64),
  "rt-speak": realtimeSpeak,
  "rt-prefetch": realtimeSpeak,
  "rec-start": recStart,
  "rec-stop": () => {
    const r = stopRec();
    return r ? { ok: true, ...r } : { ok: false, error: "没有在录音" };
  },
  "rec-play": recPlay,
  stop: () => {
    stopAll();
    return OK;
  },
  pause: pausePlayback,
  resume: resumePlayback,
};

function unknownOffscreenMessage(msg) {
  console.warn("[ft:offscreen] unknown message", msg.type);
  stopAll();
  return OK;
}

chrome.runtime.onMessage.addListener((msg, _s, send) => {
  if (msg.target !== "offscreen") return;
  const handler = Object.hasOwn(offscreenHandlers, msg.type)
    ? offscreenHandlers[msg.type]
    : unknownOffscreenMessage;
  Promise.resolve()
    .then(() => handler(msg))
    .then(send, (e) => {
      console.warn("[ft:offscreen]", msg.type, "failed", e);
      send({ ok: false, error: String(e?.message || e) });
    });
  return true;
});
FTTrace.captureGlobalErrors("offscreen");
