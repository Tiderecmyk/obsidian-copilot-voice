# Copilot Voice

**Give [Copilot for Obsidian](https://github.com/logancyang/obsidian-copilot) a voice: read replies aloud, talk to it with your microphone, and hold hands-free voice calls.**

Copilot Voice is a desktop companion plugin for the Copilot for Obsidian plugin (plugin id `copilot`). It adds five things to the Copilot chat view:

- **Read replies aloud** — a 🔊 button on every Copilot reply. Click to play, click again to stop.
- **Auto-read new replies** — when enabled, a newly completed Copilot reply is spoken automatically. Only replies that finish within 30 minutes after you send a message are auto-read; chat history is not read at startup.
- **Voice input** — a 🎤 button next to the Copilot send button. Click it, speak, and your words are transcribed and placed into the Copilot input box (optionally sent automatically).
- **Call mode** — click 🎤 to start a hands-free, continuous voice conversation. The microphone stays open, a short silence ends your turn, replies are spoken while they are still being generated, and you can interrupt the voice simply by speaking. Click 🎤 again to hang up (or stay silent for 60 seconds).
- **Immersive playback view** — a dedicated opaque voice screen with a large gold-rimmed circular visualizer, current chat model and speech model labels. Click the circle or close button, or press Escape, to stop and return.

![Copilot Voice dedicated playback screen with a gold-rimmed circular visualizer and current chat and speech model labels](./docs/images/playback-screen.png)

*Copilot Voice 1.7.0: the dedicated deep-blue playback screen, gold-rimmed visualizer, and current chat/speech model labels. Reduced-motion mode keeps the same layout with a static visualizer and no animation loop.*

> [!important]
> - **Desktop only.** The plugin uses Node.js APIs (local Whisper process, HTTPS/WebSocket synthesis) and Web Audio.
> - **Requires the Copilot for Obsidian plugin.** Developed and tested with Copilot **4.2.0** on Obsidian **1.10.6** (Windows). The plugin attaches its buttons to Copilot's chat view; UI changes in future Copilot releases may require updates.
> - The settings page is currently written in **Chinese**; an English UI is planned.

---

## Features

### Read aloud

| | |
| --- | --- |
| **Microsoft Edge neural voices** | Free, no account required. Browse and search all ~300 Edge read-aloud voices, with rate and pitch controls. This uses the same (unofficial) online interface as Edge's "Read aloud" feature and may stop working without notice. |
| **ElevenLabs voices** | Requires an ElevenLabs API key (speech is billed to your own ElevenLabs account). Supports custom and preset voices, models `eleven_v4`, `eleven_v3`, `eleven_multilingual_v2`, `eleven_v4_turbo`, stability and similarity controls, and a preview button. |
| **My voices** | The ElevenLabs voice dropdown lists the voices in your own account (with a refresh button); you can also paste a voice ID manually. |
| **Tone prefix** | Optional text prepended to every spoken passage, e.g. `[softly]` or `[whispers]` (supported by `eleven_v3` / `eleven_v4`). |
| **Long replies** | Replies are split at sentence boundaries; the next chunk is synthesized while the current one is playing, so long answers start quickly and play without gaps. |
| **Auto-read** | Toggle in settings, or via the command "Toggle auto-read for new replies". |
| **Dedicated playback screen** | Read-aloud opens an opaque deep-blue screen inside the current Copilot panel, with a large gold-rimmed visualizer and current chat/speech model labels. Click the circle or close button, or press Escape, to stop. Reduced-motion preferences and Motion Switch are respected. |

### Voice input

- Click 🎤 next to the Copilot send button and speak; recording stops automatically after a configurable silence (default 1.1 s), or click 🎤 again to stop.
- **Speech-to-text engines**
  - **Local whisper.cpp** (default, free, offline): point the plugin at `whisper-cli.exe` and a GGML model. Recommended: `ggml-base.bin` (about 141 MB, roughly 1–2 s per sentence); `ggml-small.bin` (about 466 MB) is more accurate but slower.
  - **ElevenLabs Scribe** (`scribe_v1`): uses the same ElevenLabs API key and consumes credits; typically ~2 s per sentence.
- Recognized text is inserted into the Copilot input box; "auto-send" can submit it immediately.
- Recognition language: auto / Chinese / English.

### Call mode

Click 🎤 (with "Call mode" enabled in settings) to start a call-style session:

- The microphone stays open. Speak a sentence and pause; silence ends your turn and the transcript is sent to Copilot.
- **Streaming read-aloud** — the reply is spoken sentence by sentence as it is generated, instead of waiting for the whole answer.
- **Barge-in** — start speaking while the reply is being read and playback stops immediately (Copilot generation is stopped as well); you can ask your next question right away.
- **Short spoken answers** — optional hint appended to each voice message asking the model to answer in a few spoken sentences, without tools or visible reasoning, to reduce latency.
- **Hide thinking / tool activity** — while a call is active, reasoning blocks and tool-call cards in the chat view are hidden so only the reply text is visible; they come back after hanging up.
- The call ends when you click 🎤 again, or after 60 seconds of silence.

### Commands

- Read the latest Copilot reply aloud
- Stop reading
- Toggle auto-read for new replies (on / off)
- Voice chat: start / stop voice input

---

## Requirements

- Obsidian desktop **1.7.0 or newer** (tested on 1.10.6, Windows).
- The **Copilot** plugin (Obsidian Copilot, `logancyang/obsidian-copilot`) installed and enabled. Version tested: 4.2.0.
- Optional, for ElevenLabs voices and Scribe transcription: an ElevenLabs API key.
- Optional, for free local speech-to-text: a [whisper.cpp](https://github.com/ggerganov/whisper.cpp) build with `whisper-cli.exe` and a GGML model file.

## Installation

### From the community directory

Once listed: **Settings → Community plugins → Browse**, search for **Copilot Voice**, then **Install** and **Enable**.

### Manual installation

1. Download `main.js`, `manifest.json` and `styles.css` from the latest GitHub release.
2. Copy them into `<your-vault>/.obsidian/plugins/copilot-voice/`.
3. Reload Obsidian and enable **Copilot Voice** under **Settings → Community plugins**.

### Beta (BRAT)

Use the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin and add the repository `https://github.com/Tiderecmyk/obsidian-copilot-voice`.

## Getting started

1. Open a Copilot chat in Obsidian and wait for a reply. A **🔊** button appears in the reply's action row — click it to hear the reply.
2. Open **Settings → Copilot Voice**:
   - Pick a **read-aloud engine**: Edge voices work immediately; for ElevenLabs paste your API key and choose one of your voices.
   - Optional: enable **auto-read new replies**.
3. To talk to Copilot, click the **🎤** button next to the send button in the Copilot input box:
   - First click (call mode off): one recording session; record → silence → transcript inserted → optional auto-send.
   - With **Call mode** on: click 🎤 to start the call, just talk, click 🎤 again to hang up.
4. For local speech-to-text, set the whisper.cpp executable and model path in settings (choose the **local** transcription engine first).

## Settings reference

The settings UI is in Chinese; the table below maps every item to English.

### Read aloud

| UI (Chinese) | English | Notes |
| --- | --- | --- |
| 朗读引擎 | Read-aloud engine | `ElevenLabs` (API key) or `Microsoft Edge` (free) |
| 自动朗读新回复 | Auto-read new replies | Speaks newly finished replies |
| ElevenLabs API Key | ElevenLabs API key | Stored locally in this plugin's `data.json`; never logged |
| 我的音色 | My voices | Lists non-preset voices from your ElevenLabs account; refresh button |
| 音色 ID | Voice ID | Manual voice ID override |
| 模型 | Model | `eleven_v4`, `eleven_v3`, `eleven_multilingual_v2`, `eleven_v4_turbo` |
| 稳定度 / 相似度 | Stability / Similarity | ElevenLabs voice settings (0–1) |
| 语气前缀（可选） | Tone prefix (optional) | e.g. `[softly]`, `[whispers]`; leave empty to disable |
| 试听 ElevenLabs 音色 | Preview ElevenLabs voice | Speaks a short sample to test the selected voice |
| 音色 / 语速 / 音调 | Voice / Rate / Pitch | Edge voice selection (8 common Chinese voices + all Edge voices), speed and pitch |

### Voice input

| UI (Chinese) | English | Notes |
| --- | --- | --- |
| 听写引擎 | Speech-to-text engine | `local` (whisper.cpp) or `ElevenLabs Scribe` |
| whisper-cli.exe 路径 | whisper.cpp executable path | Full path to `whisper-cli.exe` (local engine) |
| whisper 模型路径 | Whisper model path | Path to a GGML model file, e.g. `ggml-base.bin` |
| 识别语言 | Recognition language | auto / zh / en (local engine) |
| 说完自动发送 | Auto-send after transcription | Off = only insert into the input box |
| 静音自动结束 | Stop recording on silence | Auto-stop instead of manual stop |
| 静音多久算说完 | Silence duration | Milliseconds of silence that end a turn (default 1100) |
| 通话模式（连续对话） | Call mode (continuous) | Turns the 🎤 button into a call toggle |
| 边生成边读（通话时） | Stream replies while generating | Speak sentences as they arrive |
| 允许说话打断（通话时） | Allow barge-in | Speaking interrupts the voice |
| 通话时附加“简短口语”提示 | Append short-answer hint in calls | Add the hint below to each voice message |
| 通话提示词内容 | Call hint text | The hint text itself (editable) |
| 通话时隐藏思考 / 工具过程 | Hide reasoning / tool activity during calls | Visual only; chat history is not modified |

## Privacy and network access

Copilot Voice has **no telemetry, no analytics and no ads**. Network requests are made only to the services you enable:

- **ElevenLabs** (`api.elevenlabs.io`) — only when the ElevenLabs read-aloud engine or Scribe transcription is selected: `/v1/text-to-speech`, `/v1/speech-to-text`, and `/v1/voices`. Text/audio is processed by ElevenLabs under your own account and API key.
- **Microsoft Edge Read aloud** (`speech.platform.bing.com`) — only when an Edge voice is selected. This is the unofficial endpoint used by Edge's Read aloud; the spoken text is sent to Microsoft. No account or API key is involved.
- **Local whisper.cpp** — audio stays on your machine; the plugin spawns `whisper-cli.exe` on a temporary 16 kHz WAV recording.
- **Diagnostic log** — a small operational log is appended to `copilot-voice.log` in your operating system's temporary folder (events such as engine used, character counts, microphone level). API keys and message text are never written to it.
- Your API key and all settings are stored locally in `.obsidian/plugins/copilot-voice/data.json` (plain text, like other plugin settings). Nothing is uploaded anywhere by this plugin.

## Troubleshooting

- **Nothing is spoken / "朗读失败" notice** — if ElevenLabs is selected, make sure the API key and voice ID are set; if Edge is selected and you see HTTP 403, Microsoft may have changed the endpoint (report an issue).
- **No 🔊 / 🎤 buttons** — the Copilot plugin must be installed and enabled, and a Copilot chat must be open. After a Copilot update, selectors may need updating.
- **The 🎤 button is there but nothing gets transcribed** — the plugin shows a notice when the microphone track is muted or when it only receives silence. Check the Windows/macOS input device, its input level, and any hardware mute key. When a first click fails with "Could not start audio source", click 🎤 once more.
- **Call keeps ending by itself** — a call hangs up after 60 seconds with no speech.
- **Settings are in Chinese** — an English UI is planned; see the settings reference table above for translations.

## Known limitations

- Hooks into Copilot's chat view DOM (verified with Copilot 4.2.0); future Copilot UI changes may break it.
- The Edge voice engine relies on an unofficial Microsoft endpoint and can break at any time.
- Call mode hides reasoning/tool blocks only visually during the call; history is unchanged.
- Desktop only (Windows, macOS, Linux).

## 中文说明

**Copilot Voice** 是 Obsidian Copilot 对话插件的语音伴生插件（桌面端）：

- **朗读回复**：每条 Copilot 回复旁有 🔊 按钮，点一下朗读、再点停止；可开启「自动朗读新回复」。
- **两种音色**：微软 Edge 神经音色（免费、约 300 个音色可选，语速/音调可调）或 ElevenLabs 音色（填自己的 API Key；支持自选音色、模型、稳定度/相似度、语气前缀如 `[softly]`）。
- **语音输入**：Copilot 输入框旁的 🎤 按钮，说话后自动断句，用本地 whisper.cpp（免费离线）或 ElevenLabs Scribe 转成文字并发送。
- **通话模式**：点 🎤 进入连续对话——麦克风常开、静音自动断句、回复边生成边读、说话可打断朗读；通话中可附「简短口语」提示并隐藏思考/工具过程。再点 🎤 挂断。
- **独立播放页**：朗读时在当前 Copilot 面板打开不透明深色界面，显示金边大圆环、当前聊天模型和语音模型；点击圆环、关闭按钮或按 Esc 停止返回，支持减少动态效果。
- **设置页目前为中文**；本页英文段落即为各设置项的对照说明。

安装：将 `main.js`、`manifest.json`、`styles.css` 放入 `<vault>/.obsidian/plugins/copilot-voice/`，重载 Obsidian 后在「第三方插件」中启用；通过社区目录安装的步骤相同。

## Disclaimer

Copilot Voice is an independent community plugin and is **not affiliated with, endorsed by, or sponsored by** Obsidian, Copilot for Obsidian, ElevenLabs, or Microsoft. "Copilot" refers to the Copilot for Obsidian plugin.

## License

[MIT](./LICENSE) © 2026 tide
