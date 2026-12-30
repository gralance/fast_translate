# Privacy Policy · 隱私權政策

_Last updated: 2026-12-29_

FastTranslate is a **free, non-commercial, personal open-source project**. It has no server, no account system, no analytics, no ads and no tracking.

## What the developer collects

**Nothing.** The developer does not run any server and never receives your data: no browsing history, no selected text, no API keys, no recordings, no usage statistics.

## What stays on your computer

| Data | Where it is stored |
|---|---|
| Your API keys (OpenAI / Anthropic / Google) | `chrome.storage.local` in your own browser profile only. Never synced, never sent to the developer. Shown masked (last 4 characters) in Settings. |
| Settings, translation cache, vocabulary & pronunciation history | Your browser (`chrome.storage.local` / IndexedDB) |
| Backups (optional) | A JSON file saved to your own Downloads folder |

Uninstalling the extension deletes all of the above from the browser.

## What is sent to third parties — only when you use a feature

The extension talks **directly from your browser** to the provider you configured, using **your own key**. Nothing passes through any server of the developer.

| Feature | Sent to | What is sent |
|---|---|---|
| Translation / linking / word senses (LLM engine) | OpenAI (`api.openai.com`) or Anthropic (`api.anthropic.com`) | The text you selected, or visible paragraphs when you turn on whole-page bilingual mode |
| Cloud voice (optional) | OpenAI or Google Cloud Text-to-Speech | The text to be read aloud |
| Shadowing score (optional) | OpenAI | Your microphone recording of that sentence, only after you press record |
| Chrome built-in translator / local model (optional) | Nowhere — runs on your device (`127.0.0.1`) | — |

These requests are governed by the provider's own privacy policy and billed to your own account. If you do not want any text to leave your device, use the Chrome built-in translator or the optional local model.

## Security notes

- Keys are stored in plain form inside your browser profile, the same way Chrome stores other extension data. Anyone with access to your unlocked computer/profile could read them. Use a key with a spending limit, and revoke it at the provider if you suspect a leak.
- The debug report ("複製除錯報告") masks keys and is only copied to your clipboard; it is never uploaded.
- The source code is public so anyone can verify these statements.

## Contact

Open an issue on the GitHub repository.

---

**中文摘要：** 本擴充功能完全免費、非商業、開源。開發者**不收集任何資料**，也沒有任何伺服器。API Key 只存在你自己瀏覽器的本機儲存空間，不會同步、也不會傳給開發者。只有在你使用大模型翻譯、雲端語音或跟讀評分時，相關文字或錄音才會用**你自己的 Key** 直接送到你選擇的服務商（OpenAI / Anthropic / Google），並受其隱私政策規範。
