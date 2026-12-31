# FastTranslate

[![CI](https://github.com/gralance/fast_translate/actions/workflows/ci.yml/badge.svg)](https://github.com/gralance/fast_translate/actions/workflows/ci.yml)

**Select English on any page → Traditional Chinese translation, linked-speech IPA, key vocabulary and natural North-American read-aloud — in about one second.**
Also: whole-page bilingual view, YouTube bilingual subtitles, bilingual PDF reader and shadowing (pronunciation) scoring.

> **Free, non-commercial, personal open-source project.** No ads, no paid tier, no donations, no accounts, no tracking.
> The developer collects **no data at all**. Your API key stays **only in your own browser**. See [Privacy](#privacy--security).

![card](docs/screenshots/fasttranslate-card.png)

## Features

| | |
|---|---|
| **Selection card** | Select text → a dot appears → click it (or `Alt+T`). Shows zh-Hant translation, linked-speech IPA (連讀), weak forms, and collapsible vocabulary with context-aware senses. |
| **Read aloud** | Natural voices (OpenAI or the system voice), pause & resume, single-word playback. |
| **Shadowing** | Record yourself, get a pronunciation score. |
| **Whole-page bilingual** | Right-click → 「翻譯對照此網頁」 (any language → zh-Hant). Chinese appears under each paragraph; the original stays untouched. Only what is on screen is translated, so long pages never flood requests. |
| **YouTube** | Bilingual subtitles with adjustable size, for any caption language. Japanese, Korean, Chinese and Thai captions (including auto-generated ones without punctuation) are regrouped into whole sentences before translation; see [`bench/SEGMENT_EVAL.md`](bench/SEGMENT_EVAL.md). |
| **PDF** | Bilingual PDF reader. |
| **Taiwan phrasing** | All Chinese output (card, whole page, YouTube, PDF) goes through OpenCC s2twp: 软件→軟體, 视频→影片, 信息→資訊. On by default; can be turned off in Settings → 基本. |
| **One translation engine chain** | Every surface (card, whole page, YouTube, PDF) uses the same order: **local model** (HY-MT 1.8B / Hunyuan-MT 7B via the lecture-transcriber app, if it is running; spoken to through its OpenAI-compatible `/v1/chat/completions`, falling back to the older `/api/ext/translate` for old app versions) → **custom OpenAI-compatible endpoint** (Ollama `http://localhost:11434/v1`, LM Studio `http://localhost:1234/v1`, llama-server, vLLM, OpenRouter, Groq…; used when a base URL and model are set, key optional, 「測試連線」 lists its models) → **OpenAI** (if a key is set) → **Chrome built-in Translator** (last resort). The card shows which engine produced the translation; whole-page mode shows a short toast. Chrome's language packs download automatically on your first click (dot, page) when they are needed, with progress shown; a welcome page after install can prepare en/ja/ko in one click. |
| **Standalone** | Needs nothing else: without the app or a key it still translates with Chrome's built-in Translator. |

## Install

**From source (now):**
1. Download or clone this repo.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension/` folder.
4. Click the extension icon to open Settings. Optionally paste an OpenAI API key and/or start the lecture-transcriber app for the local model; Settings → 基本 shows the live engine status and order.

A Chrome Web Store listing is planned.

## Architecture

```mermaid
flowchart LR
  subgraph Page["Web page (content scripts)"]
    CS["content.js<br/>selection dot + card<br/>(closed shadow DOM)"]
    PG["page.js + biqueue.js<br/>whole-page bilingual"]
    YT["yt.js + segment.js<br/>YouTube subtitles<br/>(caption → sentences)"]
  end

  subgraph SW["Service worker (background.js)"]
    EN["bg/enrich.js<br/>4 parallel sections"]
    TR["bg/translate.js<br/>engine chain:<br/>local → OpenAI<br/>(app reachability cached)"]
    PH["phon.js<br/>CMUdict + ECDICT<br/>(local, ~0 ms)"]
    RL["Linking rules<br/>(local, ~0 ms)"]
    Q["limiter.js<br/>max 10 LLM calls in flight"]
    C["Cache<br/>LRU + IndexedDB"]
    T["trace.js<br/>step tracing"]
    ZH["zhtw.js + OpenCC<br/>s2twp, single exit<br/>for all Chinese output"]
  end

  OFF["offscreen.html<br/>audio playback / recording"]

  subgraph Cloud["Your own API key"]
    OA["OpenAI"]
  end
  LM["Local model (1st choice)<br/>HY-MT 1.8B / Hunyuan-MT 7B<br/>lecture-transcriber on 127.0.0.1"]
  CT["Chrome built-in Translator<br/>(last resort, runs in the page)"]

  CS <-- "port: one message<br/>per finished section" --> EN
  PG --> TR
  YT --> TR
  EN --> TR
  TR --> LM
  TR --> Q
  EN --> PH
  EN --> RL
  EN --> C
  EN --> ZH
  Q --> ZH
  EN --> Q
  Q --> OA
  CS -. "neither local nor OpenAI" .-> CT
  PG -. "neither local nor OpenAI" .-> CT
  SW --> OFF
  OFF --> OA
```

### The card's four sections

Each section starts at the same time and is shown **as soon as it is ready**. Nothing streams token by token, and a slow section never blocks the others.

| Section | Source | Typical time |
|---|---|---|
| Linked IPA | Local CMUdict + linking rules; the LLM only fills gaps | ~0 ms, refined later |
| Vocabulary | Local ECDICT gives candidate senses; the LLM only picks a **sense number** using the sentence as context | ~0 ms + a few output tokens |
| Translation | Engine chain: local model → custom endpoint → OpenAI → Chrome built-in (tagged on the card) | ≈ 0.2–1 s |
| Linking explanations | Rules first, LLM adds what is missing | ≈ 0.5–1 s |

## How it gets to about one second

Before this work, one big LLM request produced translation, IPA, linking and vocabulary together. That took **≈ 10 s** for a 135-word paragraph.

```mermaid
sequenceDiagram
  autonumber
  participant U as You
  participant C as Card (content.js)
  participant B as Background
  participant L as Local dictionary
  participant M as Model

  U->>C: Select text
  Note over C: Dot appears after 300 ms<br/>(selection stable)
  C->>B: Prefetch, before you click
  par In parallel
    B->>L: IPA, senses, linking rules
    L-->>B: ~0 ms
  and
    B->>M: Translate (sentences in parallel)
  and
    B->>M: Pick sense numbers / extra linking
  end
  U->>C: Click dot (≈ 0.8 s later)
  B-->>C: Cached sections appear at once
  M-->>B: Translation
  B-->>C: Translation section appears
```

| # | Technique | Effect (135-word paragraph) |
|---|---|---|
| 1 | Standard IPA from a local dictionary instead of the LLM | IPA in ~1 ms; more accurate (49/50 spot check) |
| 2 | Split one big request into **parallel sections**, each shown when done | ≈ 10 s → as slow as the slowest section |
| 3 | LLM chooses a **sense index** from dictionary candidates instead of writing definitions | A few output tokens instead of hundreds |
| 4 | **Rules first** for linking; the LLM only adds what the rules missed | Most linking is ~0 ms |
| 5 | **Prefetch** when the dot appears, before you click | Hides ≈ 0.8 s |
| 6 | Local model: **split by sentence**, 4 parallel slots + flash attention | 2.1 s → **1.0 s** (median 0.37 s, P90 0.70 s) |
| 7 | Section cache (memory LRU + IndexedDB) | Repeats are instant |
| 8 | HTTPS pre-warm, `max_tokens` caps, short prompts, at most 10 concurrent LLM requests | Lower P90, no runaway output, no rate-limit storms |
| 9 | Whole-page mode translates **only what is on screen**, batched, at most 3 requests at a time | Huge pages stay fast and cheap |

Measured numbers and method: [`bench/RESULTS.md`](bench/RESULTS.md).

## Reliability

- **Timeouts on every external step.** Dictionary load, offscreen page, IndexedDB and each section have their own timeout, so the card never spins forever.
- **Built-in tracing.** Each request has a trace id, and every step is logged. On error, the card offers 「複製除錯報告」, with keys masked.
- **Self-heal on update.** Already-open tabs are re-injected, stale state is cleared, and keys and settings are kept.
- **Tests:**

  | Command | What it runs | Time |
  |---|---|---|
  | `npm test` | ESLint (`no-undef`) + unit tests | < 1 s |
  | `npm run e2e` | Headless smoke test | ≈ 2 s |
  | `npm run e2e:full` | Full headless suite (upgrade path, every voice, failure modes) | ≈ 50 s |
  | `npm run eval:segment` | Caption segmentation eval (ja/ko, offline) | < 1 s |
  | `npm run eval:translate` | ja/ko translation check with the local model (needs `../lecture-transcriber`) | ≈ 35 s |

  CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs lint, unit tests, the segmentation eval and the headless smoke test on Chrome for Testing.

## Local model choice

The optional local model currently defaults to **HY-MT1.5-1.8B** (Tencent Hunyuan; Hunyuan-MT-7B is also available). It is the first engine in the chain when the app is running; otherwise the extension uses OpenAI (with a key) or the Chrome built-in translator.

Users should be able to pick where their model comes from. Planned: a model picker with similarly small (about 0.5–4B parameters), non-Chinese-origin alternatives, so that it can run on a laptop. Candidates to evaluate:
- Meta NLLB-200 distilled 600M (translation-specific)
- Helsinki-NLP OPUS-MT en→zh (tiny, translation-specific)
- Google Gemma (small sizes)
- Meta Llama 3.2 1B/3B
- Microsoft Phi-4-mini

Each candidate will be benchmarked for speed and quality before it is offered. Model weights are downloaded by the user from their original publishers and keep their own licenses.

## Development

```bash
npm install
npm test          # lint + unit tests
npm run e2e       # headless smoke test (local Chrome; set CHROME_PATH for Chrome for Testing)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for code style and commit conventions.

Code layout:

| Path | Responsibility |
|---|---|
| `extension/background.js` | Service worker entry: loads the modules below and wires events (messages, card ports, context menus, shortcuts, install/update self-heal, backup alarm, debug report) |
| `extension/bg/core.js` | Shared by all bg modules: log prefix, `getSettings`, `withTimeout`, key checks |
| `extension/bg/llm.js` | One OpenAI-compatible chat/completions client for every provider profile (OpenAI, custom endpoint), OpenAI-only APIs, and the shared limit of 10 calls in flight |
| `extension/bg/translate.js` | Translation engine chain for every surface (local model → OpenAI; the caller falls back to Chrome built-in), cached app reachability (300 ms probe), bilingual batches |
| `extension/bg/enrich.js` | Selection card: per-section runners (tr / ipa / link / vocab), caching, prefetch jobs |
| `extension/bg/audio.js` | TTS engines, OpenAI Realtime, offscreen document lifecycle, playback |
| `extension/bg/shadowing.js` | Shadowing: recording via offscreen and pronunciation scoring |
| `extension/content.js` | Selection dot + card UI (closed shadow DOM) |
| `extension/offscreen.js` | Audio playback, Realtime PCM streaming, microphone recording |
| `extension/lib/` | Pure / shared helpers: `enrich`, `phon`, `lang`, `limiter`, `biqueue`, `bitrans`, `engine` (pure engine-chain decision), `oaclient` (provider profiles: base URL, key, model, promptStyle), `store`, `trace`, `settings`, `backup`, `util` |
| `extension/lib/segment.js` | Pure `segmentCaptions(events, lang)`: YouTube caption events → sentences (pauses, `Intl.Segmenter`, Korean endings, length caps) |
| `extension/lib/zhtw.js` + `lib/vendor/opencc-cn2t.js` | `FTZh.toTaiwan()`: OpenCC s2twp, loaded only in the service worker; content scripts convert through a `zh-tw` message |
| `extension/page.js`, `yt.js`, `pdfview.js` | Whole-page bilingual, YouTube subtitles, PDF viewer |

The `bg/*.js` files share one global scope (`importScripts`); each declares what it provides in a `/* exported … */` comment, which ESLint reads so `no-undef` still catches typos. Startup side effects live only in `background.js`, after every module has loaded.

## Privacy & security

- **No data collection.** No server, analytics, ads or telemetry. The developer never receives your text, keys or recordings.
- **Your key stays in your browser.** It is stored in `chrome.storage.local`, never synced and never sent to the developer, and only shown masked.
- **Direct requests only.** Text is sent only when you use a feature, directly from your browser to OpenAI, using *your* key, and only when the local model is not available (or for OpenAI-only features such as voices and scoring). The provider's privacy policy applies.
- **Fully offline is possible.** The Chrome built-in translator and the optional local model keep text on your device.
- **Open source.** Anyone can verify these claims in the code.

Full policy: [PRIVACY.md](PRIVACY.md).

## Disclaimer

- Translations, IPA, pronunciation scores and definitions are generated automatically and **may be wrong**. Do not rely on them for legal, medical, safety-critical or other high-stakes purposes.
- **Your API usage is billed by your provider to your own account.** Set a spending limit on your key.
- Not affiliated with, endorsed by or sponsored by OpenAI, Google, YouTube or Tencent (HY-MT).
- Provided **"as is", without warranty of any kind** (see [LICENSE](LICENSE)).
- This is a personal learning project. It is not a commercial product or service, and the developer receives no compensation of any kind from it.

## License

[MIT](LICENSE) © 2026 gralance.
Bundled data and code: CMU Pronouncing Dictionary (BSD-style), ECDICT (MIT), opencc-js (MIT; dictionaries Apache-2.0); see [`extension/data/THIRD_PARTY_LICENSES.txt`](extension/data/THIRD_PARTY_LICENSES.txt).

---

### 中文簡介

FastTranslate 是**完全免費、非商業、個人開源**的 Chrome 擴充功能：選取英文（或日文、韓文等），約 1 秒內就能看到繁體中文翻譯、連讀音標、生詞與自然的北美口音朗讀。另外支援整頁翻譯對照（任何語言→繁中）、YouTube 雙語字幕、PDF 雙語閱讀與跟讀評分。

**隱私：** 開發者**不收集任何資料**，也沒有任何伺服器。API Key 只存在你自己的瀏覽器裡，不會同步，也不會傳給開發者。只有在你使用功能時，文字才會用你自己的 Key 直接送到你選擇的服務商。
