# YouTube Japanese / Korean captions: segmentation and translation eval

**Short version, for readers who don't read Japanese or Korean.** Every number here comes from a script that
checks the output against **sentences that people already punctuated**. Nobody's opinion of the Japanese goes
into it, so you can trust the numbers without reading the source language.

- **Captions with punctuation** (usually typed by people): the new splitter finds **100 %** of the real sentence
  ends in both languages. In Japanese 97 % of its cuts are real sentence ends. In Korean it's 78 %: very long
  sentences get one extra cut so the caption stays readable. Overall F1 is 0.98 for Japanese and 0.88 for Korean.
- **Auto-generated captions** (YouTube speech recognition, no punctuation at all): the splitter can only go by
  pauses and, for Korean, by typical sentence endings. It finds **82–87 %** of the sentence ends, and about
  **60–70 %** of its cuts are real sentence ends. The rest fall at a natural pause inside a sentence. F1 is
  0.74 for Japanese and 0.71 for Korean. That's clearly better than 3-second chunks (0.51 / 0.56) and much
  better than the old English rules would do on these languages (0.33 / 0.32).
- **Why this matters for translation**: with the local HY-MT1.5-1.8B model, translating a whole sentence scores
  **chrF 24.8** (Japanese) and **26.2** (Korean) against the human reference. Cutting each sentence in half and
  translating the halves separately (what bad segmentation does) drops that to **15.9** and **19.7**. The
  example rows below show how: the halves produce made-up words and broken meaning.
- In every run, no text was lost or duplicated, and start times never went backwards.

Reproduce: `npm run eval:segment` (≈0.4 s, offline) and `npm run eval:translate` (≈35 s; needs `../lecture-transcriber`
with `HY-MT1.5-1.8B-Q8_0.gguf`; it starts its own private instance on free ports and stops it at the end).
Full generated tables: [segment-eval-results.md](segment-eval-results.md), [translate-eval-results.md](translate-eval-results.md).

## Method

**Data.** 297 Japanese and 145 Korean sentences with Mandarin translations, sampled at random from
[Tatoeba](https://tatoeba.org) (CC BY 2.0 FR). They're stored unmodified, with sentence id and author, in
`bench/data/tatoeba-{ja,ko}.json`; `bench/fetch-tatoeba.mjs` refreshes them. Only sentences that end in
punctuation are used, and they're grouped into "documents" of 8 consecutive sentences. The ground truth is where
each sentence ends.

**Simulated caption tracks** (seeded, so runs are reproducible):

| condition | what the splitter sees |
|---|---|
| manual | punctuation kept; caption lines of 8–24 characters cut at random positions (often mid-sentence); 100–300 ms between lines |
| auto (ASR) | punctuation removed; Japanese cut into 1–4-character tokens at random points (including inside words), Korean into words; timing from a speaking rate (7.5 chars/s ja, 5.5 syllables/s ko, ±30 % jitter); after each sentence a pause from a lognormal distribution (median 600 ms), except that 25 % of sentence ends get **no** pause; 4 % of tokens are followed by a 0.4–1.2 s pause **inside** a sentence |

**Systems compared.** `lib/segment.js` (new); the 0.7 English splitter, i.e. what the old rules would do with
these languages (0.7 didn't segment ja/ko at all and showed YouTube's native captions); and naive fixed 3-second
windows.

**Metrics.** Boundary precision, recall and F1. "Exact" means the boundary is at the same character. "±1 event"
means it's within one caption token, which is what matters on screen. 95 % confidence intervals come from a
bootstrap over documents (1,000 resamples). Also reported: segment length in characters and seconds, the share
of segments over the caps (40 chars; 3 s without punctuation, 5 s with), fragments shorter than 4 characters,
and whether all text is preserved and times are monotonic.

**Translation check.** For 50 Japanese and 50 Korean sentences we translate (a) the whole sentence and (b) its
two halves separately, then join them. Both are scored with chrF (character n-grams, β=2) against the Tatoeba
Chinese reference. Reference and output both go through OpenCC s2twp first, so Simplified vs Traditional
spelling never counts as an error. Absolute chrF is low because there's only one short reference per sentence
and many valid ways to translate it. Read the comparison between (a) and (b), not the absolute value.

## Results (default simulation)

| condition | segment.js F1 ±1 [95 % CI] | P / R | fixed 3 s F1 | 0.7 English rules F1 | over caps | fragments <4 |
|---|---|---|---|---|---|---|
| ja manual | **0.98** [0.97–0.99] | 0.97 / 1.00 | 0.67 | 0.00 | 0 % | 0 % |
| ja auto | **0.74** [0.70–0.78] | 0.68 / 0.82 | 0.51 | 0.33 | 8 % | 1 % |
| ko manual | **0.88** [0.76–0.96] | 0.78 / 1.00 | 0.76 | 0.36 | 0 % | 0 % |
| ko auto | **0.71** [0.60–0.80] | 0.59 / 0.87 | 0.56 | 0.32 | 13 % | 3 % |

**Sensitivity (auto captions).** The result depends on how clearly the speaker pauses between sentences:

| lang | sentence ends with no pause | median end pause 400 ms | 700 ms | 1000 ms |
|---|---|---|---|---|
| ja | 0 % | 0.76 | 0.82 | 0.84 |
| ja | 25 % | 0.70 | 0.76 | 0.77 |
| ja | 50 % | 0.60 | 0.65 | 0.66 |
| ko | 0 % | 0.68 | 0.70 | 0.73 |
| ko | 25 % | 0.66 | 0.71 | 0.73 |
| ko | 50 % | 0.67 | 0.68 | 0.68 |

A design choice the eval changed: with a strict 3 s cap, ordinary punctuated sentences were cut in two (ja manual
precision 0.84, ko 0.53). Text that has sentence punctuation now gets a 5 s cap, which raised precision to 0.97 / 0.78.

## Example rows

Auto-caption style input (punctuation removed, 3-character tokens, 0.8 s pause between sentences) → `segmentCaptions(…, "ja")`:

| input sentences (Tatoeba) | segments |
|---|---|
| きみ、人をおこらせる才能だけはぴか一だよね。 / 彼女は私を見るとすぐに私の方へ走り出した。 / 私は今度の日曜日は家にいません。 | `きみ人をおこらせる才能だけはぴか一だよね` · `彼女は私を見るとすぐに私の方へ走り出した` · `私は今度の日曜日は家にいません` |
| 극장 앞에서 만납시다. / 나가게 해줘! / 계속 미소지어. (ko, words, 0.5 s pauses — below the 0.7 s pause rule, so the cuts come from the Korean sentence endings; with 0.3 s pauses the first two are merged) | `극장 앞에서 만납시다` · `나가게 해줘` · `계속 미소지어` |

Translation (local HY-MT1.5-1.8B, after s2twp):

| source | reference | whole sentence → | two halves → |
|---|---|---|---|
| 彼女は私を見るとすぐに私の方へ走り出した。 | 她一見到我就馬上跑了過來。 | 她一看到我，就立刻朝我的方向跑了過來。 | 她一看到我之後，立刻就…他立刻朝我的方向跑去。 |
| 私は今度の日曜日は家にいません。 | 我下週日不在家。 | 我這個週日不在家。 | 我這次是週日來的。他不在家裡。 |
| 계속 미소지어. | 保持微笑。 | 繼續微笑著。 | 繼續吧米索吉爾。 |
| 공항은 어디에 있습니까? | 機場在哪裡？ | 機場位在什麼地方呢？ | 機場位於哪裡？有嗎？ |

## Limitations

- **The timing is simulated.** Real YouTube auto captions have their own timing quirks: word timestamps that
  are early or late, and music or noise. We did **not** use real YouTube caption files. Downloading them
  automatically goes against YouTube's terms and needs network access, so the eval is synthetic by design.
  If you want to spot-check a real video, open it with captions on and press 「複製除錯報告」. The trace
  includes the number of segments.
- Tatoeba sentences are short (≈15 Japanese characters), shorter than typical spoken sentences. Long spoken
  sentences rely more on the 3 s / 40-character caps, so expect more mid-sentence cuts than these numbers show.
- With no punctuation, a pause inside a sentence looks the same as a sentence end. This sets the ceiling for
  auto captions, and it's why precision is about 0.6–0.7.
- n = 50 sentences per language for the translation check, so treat the chrF gap as indicative, not a precise
  measurement.
