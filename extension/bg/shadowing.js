/* exported handleRecStart, handleRecStop, stopRecording */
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
  ]
    .filter(Boolean)
    .join("\n");
}

async function evaluate(text, ref, wavB64) {
  const s = await getSettings();
  if (!s.openaiKey) throw new Error("跟读评分需要 OpenAI API Key");
  const body = {
    model: s.evalModel,
    modalities: ["text"],
    messages: [
      { role: "system", content: EVAL_PROMPT },
      {
        role: "user",
        content: [
          { type: "input_audio", input_audio: { data: wavB64, format: "wav" } },
          { type: "text", text: evalHint(text, ref) },
        ],
      },
    ],
  };
  let last = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await openaiPost("chat/completions", s, body);
    if (!res.ok) throw await httpError("评分失败", res);
    last = (await res.json()).choices?.[0]?.message?.content || "";
    const result = FTUtil.extractJsonObject(last);
    if (result) return result;
  }
  throw Object.assign(new Error("模型说没有听到录音：" + last.slice(0, 120)), { noAudio: true });
}

function recordingProblem(r) {
  if (r.seconds >= 0.5) return null;
  if (r.rawSeconds < 0.5)
    return `录音模块没有收到任何音频（录到 ${r.rawSeconds.toFixed(1)} 秒，AudioContext：${r.ctxState}）。请重新载入扩展再试。`;
  if (r.peak < 0.002)
    return `录到 ${r.rawSeconds.toFixed(1)} 秒但几乎全是静音（峰值 ${r.peak.toFixed(4)}）：Chrome 可能用了错误的麦克风，或 macOS 没允许 Chrome 使用麦克风。`;
  return `声音太短（${r.seconds.toFixed(1)} 秒，峰值 ${r.peak.toFixed(3)}），请念完整句再按结束。`;
}

/**
 * Starts shadowing recording and reports the state to the card.
 * @param {(m: object) => boolean} post
 */
async function handleRecStart(post) {
  try {
    const r = await toOffscreen({ type: "rec-start" });
    post({
      type: "rec",
      state: r?.ok ? "recording" : "error",
      error: r?.error || (r ? undefined : "录音模块没有回应"),
    });
  } catch (e) {
    console.warn(LOG, "rec-start failed", e);
    post({ type: "rec", state: "error", error: "无法启动录音：" + errText(e) });
  }
}

/**
 * Stops recording, scores the attempt and posts the result.
 * @param {{text: string}} msg
 * @param {(m: object) => boolean} post
 */
async function handleRecStop(msg, post) {
  const r = await stopRecording().catch((e) => ({ ok: false, error: errText(e) }));
  if (!r?.ok) return post({ type: "rec", state: "error", error: r?.error || "录音模块没有回应" });
  const problem = recordingProblem(r);
  if (problem) return post({ type: "rec", state: "error", error: problem });
  post({ type: "rec", state: "scoring" });
  try {
    console.log(LOG, "rec", {
      seconds: r.seconds,
      raw: r.rawSeconds,
      peak: r.peak,
      ctx: r.ctxState,
      kb: Math.round((r.b64.length * 0.75) / 1024),
    });
    const result = await evaluate(msg.text, msg.ref || {}, r.b64);
    post({ type: "score", result });
    FTStore.put("attempts", null, {
      ts: Date.now(),
      text: msg.text,
      overall: result.overall,
      scores: result.scores,
      patterns: result.patterns || [],
    });
  } catch (e) {
    console.warn(LOG, "evaluate failed", e);
    const info = ` （录音 ${r.seconds.toFixed(1)} 秒，峰值 ${r.peak?.toFixed(3)}，可按「▶ 我的录音」确认有没有声音）`;
    post({ type: "rec", state: "error", error: errText(e) + (e.noAudio ? info : "") });
  }
}

/**
 * Stops the offscreen recorder.
 * @returns {Promise<object>} the recording or an error
 */
const stopRecording = () =>
  withTimeout(
    chrome.runtime.sendMessage({ target: "offscreen", type: "rec-stop" }),
    OFFSCREEN_TIMEOUT_MS,
    "offscreen rec-stop",
  );
