# Contributing to FastTranslate

Thanks for helping. FastTranslate is a free, non-commercial, personal open-source project, so issues and PRs are
reviewed on a best-effort basis.

## Setup

```bash
git clone https://github.com/gralance/fast_translate.git
cd fast_translate
npm ci
```

Load the extension: `chrome://extensions` → Developer mode → **Load unpacked** → choose `extension/`.
After changing code, click the reload icon on the extension card. Open tabs are re-injected automatically.

## Tests

| Command | What | Needs |
|---|---|---|
| `npm test` | ESLint + unit tests (`tests/*.test.js`, Node's built-in runner) | Node LTS |
| `npm run e2e` | Headless smoke test of the real extension (stubbed translator, no keys) | Chrome; set `CHROME_PATH` to Chrome for Testing if your Chrome refuses unpacked extensions |
| `npm run e2e:full` | Full headless suite. Local-model cases start a private `../lecture-transcriber` on free ports and are skipped if it is missing | Chrome, optionally the app + model |
| `npm run eval:segment` | YouTube caption segmentation eval (offline) | Node |
| `npm run eval:translate` | ja/ko → zh translation check with the local model | `../lecture-transcriber` + HY-MT1.5-1.8B |

Run `npm test && npm run e2e` before opening a PR. CI runs the same checks.
Tests never use your Chrome profile, and they never call paid APIs unless you set `OPENAI_API_KEY` for the full suite yourself.

## Code style

- **One responsibility per function.** Prefer pure functions in `extension/lib/` (no DOM, no `chrome.*`) so they can
  be unit-tested in Node. Wiring (events, messages, DOM) stays in the entry files.
- New modules start with `// @ts-check` and have JSDoc types on exported functions.
- **No silent failures.** Every `catch` either recovers visibly or logs with the module prefix (`[ft:bg]`,
  `[ft:yt]` …) or `FTTrace.error(...)`. Never log API keys. Selected text is logged only as its length plus the
  first 30 characters.
- **No remote code** (Manifest V3). Third-party code is vendored under `extension/lib/vendor/` and its license is
  added to `extension/data/THIRD_PARTY_LICENSES.txt`.
- User-facing strings are Traditional Chinese (Taiwan). Code comments may be Chinese or English.
- Formatting follows `.editorconfig` (2 spaces, LF). ESLint must pass: `npm run lint`.

## Commits and PRs

- Small commits that each pass `npm test`. Use an imperative subject line of 72 characters or fewer, e.g.
  `YouTube: segment Japanese captions`, and explain the *why* in the body.
- When you change behaviour, update or add a test. When you change speed or quality, include numbers (see
  `bench/`).
- Bug reports: in the card or the settings page, click 「複製除錯報告」 and paste the report. It masks keys.

## License

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
