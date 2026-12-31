# Privacy Policy · 隱私權政策

_Last updated: 2026-12-29_

FastTranslate is a **free, non-commercial, personal open-source project**. It has no server, no account system, no analytics, no ads and no tracking.

## What the developer collects

**Nothing.** The developer does not run any server and never receives your data: no browsing history, no selected text, no API keys, no recordings, no usage statistics.

## What stays on your computer

| Data | Where it is stored |
|---|---|
| Your OpenAI API key, and the optional custom endpoint key | `chrome.storage.local` in your own browser profile only. Never synced, never sent to the developer, never logged; masked in debug reports. Shown masked (last 4 characters) in Settings. |
| Settings, translation cache, vocabulary & pronunciation history | Your browser (`chrome.storage.local` / IndexedDB) |
| Backups (optional) | A JSON file saved to your own Downloads folder |

Uninstalling the extension deletes all of the above from the browser.

## What is sent to third parties — only when you use a feature

The extension talks **directly from your browser** to OpenAI, using **your own key**, only when a feature needs it. Nothing passes through any server of the developer.

| Feature | Sent to | What is sent |
|---|---|---|
| Translation, only when the local model is not running (engine order: local model → custom endpoint → OpenAI → Chrome built-in) | The custom OpenAI-compatible endpoint you configured (e.g. Ollama / LM Studio on your machine, or OpenRouter / Groq), else OpenAI (`api.openai.com`) | The text you selected, or visible paragraphs when you turn on whole-page bilingual mode / YouTube / PDF |
| Linking / word senses refinement (optional) | OpenAI | The text you selected |
| Cloud voice (optional) | OpenAI | The text to be read aloud |
| Shadowing score (optional) | OpenAI | Your microphone recording of that sentence, only after you press record |
| Local model (lecture-transcriber app) / Chrome built-in translator | Nowhere — runs on your device (`127.0.0.1`) | — |

These requests are governed by the provider's own privacy policy and billed to your own account. If you do not want any text to leave your device, do not set an OpenAI key (and only point the custom endpoint at a server on your own machine, such as `http://localhost:11434/v1`): translation then uses only the local model and the Chrome built-in translator, both on your device.

## Security notes

- Keys are stored in plain form inside your browser profile, the same way Chrome stores other extension data. Anyone with access to your unlocked computer/profile could read them. Use a key with a spending limit, and revoke it at the provider if you suspect a leak.
- The debug report ("複製除錯報告") masks keys and is only copied to your clipboard; it is never uploaded.
- The source code is public so anyone can verify these statements.

## Contact

Open an issue on the GitHub repository.

---

**中文摘要：** 本擴充功能完全免費、非商業、開源。開發者**不收集任何資料**，也沒有任何伺服器。API Key 只存在你自己瀏覽器的本機儲存空間，不會同步、也不會傳給開發者。只有在你使用大模型翻譯、雲端語音或跟讀評分時，相關文字或錄音才會用**你自己的 Key** 直接送到 OpenAI，並受其隱私政策規範。翻譯優先使用本機的本地模型；本地模型沒開時才用你自訂的 OpenAI 相容端點（如本機 Ollama / LM Studio，文字送到你填的網址）或 OpenAI，都沒有時用 Chrome 內建翻譯（也在本機）。
