# FastTranslate — Chrome 划词翻译与连音发音学习扩展 · 设计文件 v0.2

> 日期：2026-12-24 ・ 状态：初稿第二版（已纳入使用者决定）
>
> **历史文件。** 0.9.0 起已移除 Claude / Anthropic 与 Google Cloud TTS：翻译统一走引擎链「本地模型（课堂逐字稿 App）→ OpenAI → Chrome 内建」，朗读为 OpenAI 或系统语音。现况见 README。

## 0. 已确定的决定

| 项目 | 决定 |
|---|---|
| 译文语言 | **繁体中文（zh-Hant / 台湾用语）** |
| 使用者程度 | 托福约 100 分（词汇量约 8,000–10,000 词族） |
| 大模型 | 先用 **Claude**；通过 Provider 接口，日后可切换为 **OpenAI** |
| Google | 用 **Google Cloud Text-to-Speech** 提供自然的北美口音朗读（另可选 Google 翻译作为备援） |
| 付费 | 接受付费 API |
| 设计原则 | **简单、快速**：只保留核心功能，其余全部砍掉 |

## 1. 只保留的核心功能（v1）

1. **选取文字 → 快捷键 `Alt+T`** → 弹出结果卡片。（不做浮动按钮、右键菜单）
2. **繁体中文翻译**。
3. **生词解说**：音标（美式 IPA）、词性、繁中释义、语境中的意思、一个例句。
4. **整段北美口音朗读**，要有**自然连音**；单词也能单独发音。
5. **连音标注**：标出段落中哪里会连读、怎么读，并附上连音后的音标与说明。

### 明确砍掉的功能
整页双语翻译、YouTube 字幕、生词本、Anki 导出、复习系统、跨设备同步、右键菜单、浮动按钮、英式口音、逐词高亮（v1 不做）、Mac 内建词典整合（见 §7）。

## 2. 速度策略：分两段显示

0.2–0.3 秒内能拿到的只有本机算出来的结果；大模型和云端语音都需要 0.4 秒以上。
所以卡片分两段显示：

| 阶段 | 内容 | 来源 | 目标延迟 |
|---|---|---|---|
| **第一段（本地即时）** | 繁中草稿译文、生词 + 音标 + 简要释义、**初步连音标注** | Chrome Translator API（本机模型）、离线词典、本地连音规则引擎 | **≤ 200 ms** |
| **第二段（云端增强，逐步补上）** | 更自然的繁中译文、语境释义、例句、修正后的连音说明 | Claude（streaming） | 首字 0.4–0.8 s，约 1.5–2 s 完成 |
| **朗读** | 整段连音朗读音频 | Google Cloud TTS | 按下快捷键时就**预先请求**；点击时通常已就绪；未命中时 0.4–0.8 s 开始播放 |

### 加速手段（全部保留）
- **常驻内存**：用 Offscreen Document 让翻译模型、词典、连音引擎一直在内存中，避免 MV3 service worker 冷启动。
- **缓存**：以段落 hash 为 key，缓存翻译、大模型结果、TTS 音频（内存 LRU + IndexedDB）。同一段第二次打开 ≈ 0 ms。
- **轻量界面**：原生 JS + Shadow DOM，content script < 30 KB，不用 React。
- **预热**：按下快捷键的同时，并行启动本地处理、Claude 请求、TTS 请求。
- **连接预热 + prompt caching**：缩短 Claude 首字延迟。

## 3. 生词判定（托福 100 分）

完全在本地完成，< 10 ms：
1. 分词 + 词形还原（running → run、studies → study），利用 ECDICT 的 `exchange` 字段。
2. 以下情况视为**生词**：
   - 词频排名 > 8,000（以 ECDICT `frq`/`bnc` 为准），**或**
   - 带有 GRE 标签、但不在托福核心词表内，**或**
   - 词典中查不到的学术/专业词。
3. 排除专有名词（句中首字母大写）、数字、极常见的功能词。
4. 卡片右上角有「太简单 / 太难」微调按钮，用来调整阈值（只存一个数字，不做生词本）。

片语与惯用语（如 *take for granted*）由 Claude 在第二段补上。

## 4. 朗读与连音（本设计的重点）

### 4.1 自然连音的语音
逐字拼接的朗读无法产生连音，必须用 **neural TTS**，因为这类模型以整句为单位生成，会自然出现连读、闪音、弱读。

| 优先级 | 引擎 | 声音 | 说明 |
|---|---|---|---|
| 1（默认） | **Google Cloud TTS** | `en-US` Chirp 3 HD 或 Neural2 系列 | 北美口音自然，连音表现好 |
| 2（可切换） | OpenAI TTS（`gpt-4o-mini-tts` 等） | 可用指令要求“自然、口语化的美式语速” | 日后与 OpenAI Provider 一起提供 |
| 3（离线备援） | macOS 系统语音（`chrome.tts`） | 建议安装 Premium/Enhanced 语音 | 免费、即时，但连音较弱 |

- 语速选项：0.75x / 1.0x（学习时先慢后快）。
- 单词发音：同样使用 TTS，结果缓存；离线时改用系统语音。

### 4.2 连音标注（让你看得懂为什么这样读）

**两层处理：**

**(A) 本地规则引擎（即时，≤ 30 ms）**
用 CMU Pronouncing Dictionary（ARPAbet → 美式 IPA）取得每个词的音标，再套用北美连音规则：

| 现象 | 规则 | 示例 |
|---|---|---|
| 辅音 + 元音连读 (linking) | 前一词以辅音结尾，后一词以元音开头 | *turn it off* → /tɝː.nɪ.ɾɔːf/ |
| 闪音 (flap T/D) | 元音之间的 t/d 读成 [ɾ] | *get it* → /ˈɡɛɾɪt/ |
| 腭化/同化 (assimilation) | t/d/s/z + you | *did you* → /ˈdɪdʒu/、*miss you* → /ˈmɪʃu/ |
| 省音 (elision) | 辅音丛中的 t/d 脱落 | *next day* → /nɛks deɪ/ |
| 弱读 (weak forms) | 功能词在非重读位置弱化 | *to* → /tə/、*and* → /ən/、*of* → /əv/ |
| 元音间插入滑音 (intrusion) | 元音 + 元音之间插入 /j/ 或 /w/ | *go on* → /ɡoʊ ʷɑːn/、*I am* → /aɪ ʲæm/ |
| 相同辅音合并 | 词尾与词首辅音相同 | *bad dog* → /bæ dɔːɡ/ |

**(B) Claude 校正与说明（第二段）**
把段落和本地标注一起交给 Claude，要求它：修正规则引擎的误判（例如重音、语调造成的例外），并为每个连音点写一句繁中说明。

**显示方式（示例）：**
```
What do you want to do about it?
标准：/wʌt duː juː wɑːnt tuː duː əˈbaʊt ɪt/
连读：/ˈwʌɾəjə ˈwɑːnə du əˈbaʊɾɪt/

① What do you → /ˈwʌɾəjə/   t 闪音化 + do you 弱读
② want to → /ˈwɑːnə/        口语缩读 (wanna)
③ about it → /əˈbaʊɾɪt/     t 在元音间读成闪音，并与 it 连读
```
连音点在原文上用底线标出，点击可单独播放该片段（用 TTS 合成该短语并缓存）。

## 5. 结果卡片

```
┌──────────────────────────────────────────────┐
│ 🔊 朗读  0.75x | 1x                    [×]  │
│ 译文：（繁体中文，第二段到达时平滑更新）      │
├──────────────────────────────────────────────┤
│ 连音  原文上标出连音点 ‿                     │
│ 连读音标：/…/                                │
│ ① … ② … ③ …（每点一行说明，可点击播放）     │
├──────────────────────────────────────────────┤
│ 生词                                         │
│ ubiquitous  /juˈbɪkwəɾəs/ 🔊  adj. 无所不在的│
│   语境：在本句中指……                         │
│   例：Smartphones have become ubiquitous.    │
│       智慧型手机已变得无所不在。             │
└──────────────────────────────────────────────┘
```

## 6. 系统架构

```
网页 Content Script（Shadow DOM 卡片，< 30 KB）
   │ Alt+T：送出选取文字
   ▼
Service Worker（只负责快捷键与转发）
   ▼
Offscreen Document（常驻）
 ├─ LocalTranslator   Chrome Translator API（en → zh-Hant）
 ├─ Dictionary        ECDICT 精简版（IndexedDB，热词常驻内存）
 ├─ LinkingEngine     CMUdict + 连音规则
 ├─ LLMProvider       ClaudeProvider（现在） / OpenAIProvider（日后）
 ├─ TTSProvider       GoogleTTS / OpenAITTS / SystemTTS
 └─ Cache             内存 LRU + IndexedDB
```
Content script 与 Offscreen 之间用 `chrome.runtime.connect` 长连接，第二段结果以 streaming 方式逐步推送。

### 6.1 Provider 接口（保证日后能接 OpenAI）
```ts
interface LLMProvider {
  enrich(input: EnrichInput, signal: AbortSignal): AsyncIterable<EnrichEvent>;
}
interface TTSProvider {
  synthesize(text: string, opts: { rate: number }): Promise<ArrayBuffer>;
}
type EnrichEvent =
  | { type: "translation"; text: string }
  | { type: "word"; lemma: string; ipa: string; pos: string;
      senseInContext: string; example: string; exampleZh: string }
  | { type: "phrase"; text: string; meaning: string }
  | { type: "linking"; span: string; ipa: string; rule: string; noteZh: string };
```
Claude 与 OpenAI 都被要求输出 **JSON Lines**，每行一个事件，边收边渲染。设定页只需选择 Provider、填写 API Key 与模型名称。

### 6.2 模型选择
- Claude：默认使用最快的 Haiku 级模型（`claude-haiku-5-5`），设定页可改成更强的模型。
- OpenAI：使用其小型快速模型（日后实作）。

## 7. 关于 Mac 内建词典

Chrome 扩展无法直接调用 macOS Dictionary.app，必须另外安装一个 Native Messaging 原生程序（调用 `DictionaryServices`），这样会增加安装复杂度，而且每次查询多一次进程间通信。
**决定：v1 不整合**，改用打包在扩展内的 ECDICT（开源、含音标与词频），查询速度更快。如果日后确实需要牛津等词典内容，再考虑作为选配。

## 8. 技术选型

| 项目 | 选择 |
|---|---|
| 规范 | Manifest V3 |
| 语言 / 构建 | TypeScript + Vite |
| UI | 原生 Web Components + Shadow DOM |
| 本地翻译 | Chrome Translator API（需 Chrome 138+，首次使用时下载语言包） |
| 词典 | ECDICT 精简版（约 10 万词，压缩后 ~8 MB） |
| 音标 / 连音 | CMUdict（BSD） + 自写规则引擎 |
| 大模型 | Claude（`@anthropic-ai/sdk` 或直接 fetch）→ 日后 OpenAI |
| 语音 | Google Cloud TTS → 日后 OpenAI TTS；系统语音备援 |
| 存储 | IndexedDB；API Key 存 `chrome.storage.local` |

## 9. 性能预算（从按下快捷键起算）

| 阶段 | 预算 |
|---|---|
| 取得选取文字 + 消息传递 | 10 ms |
| 本地翻译 | ≤ 150 ms |
| 生词查询 + 连音规则 | ≤ 30 ms（与翻译并行） |
| 渲染卡片 | ≤ 16 ms |
| **第一段合计** | **≤ 200 ms** |
| Claude 第一个事件 | 0.4–0.8 s |
| TTS 音频就绪 | 0.4–0.8 s（已预先请求；命中缓存为 0） |

使用 `performance.mark` 记录各阶段耗时，在设定页显示 P50/P95。

## 10. 费用估算（个人使用，粗估）

| 项目 | 单价级距 | 每月（每天约 50 段，每段约 60 词） |
|---|---|---|
| Claude Haiku 级 | 每段约输入 1.5k + 输出 0.8k tokens | 约数美元以内 |
| Google Cloud TTS（Chirp 3 HD / Neural2） | 按字符计费，有每月免费额度 | 多半在免费额度内或低于数美元 |

（实际价格以各家官网为准；缓存可以进一步降低费用。）

## 11. 风险与对策

| 风险 | 对策 |
|---|---|
| 本地规则引擎误判连音 | Claude 第二段校正；卡片上标示“初步 / 已校正” |
| Chrome Translator 繁中品质不佳 | Claude 译文到达后覆盖；若该 API 不可用，改用 Google Cloud Translation 作为第一段 |
| TTS 首次播放要等 0.5 秒左右 | 按快捷键时就预先请求；缓存；离线时用系统语音 |
| API Key 外泄 | 只在 Offscreen Document 中使用，不进入网页环境 |
| 语言包首次下载 | 安装后在设定页引导下载 |

## 12. 里程碑

- **M1（约 3–4 天）**：快捷键 → 本地繁中翻译 + 生词卡（ECDICT）+ 本地连音标注 + 系统语音朗读。
- **M2（约 2–3 天）**：ClaudeProvider streaming（译文、语境释义、例句、连音校正）+ 缓存。
- **M3（约 2 天）**：Google Cloud TTS 自然连音朗读 + 连音片段点击播放 + 语速切换。
- **M4（日后）**：OpenAIProvider（LLM + TTS）。
