# Copilot Voice 1.7.0

Give Copilot for Obsidian a voice: read replies aloud, talk with your microphone, and hold hands-free voice calls.

## New in 1.7.0

- **Dedicated playback screen** — starting read-aloud opens an opaque deep-blue voice screen inside the current Copilot panel, so chat content no longer shows through.
- **Large circular visualizer** — a gold-rimmed circle with 72 animated rays and subtle particles shows preparing and playing states. The animation loop stops as soon as playback is idle.
- **Current model labels** — see the active Copilot chat model and the selected speech engine/model below the circle.
- **Easy exit** — click the circle, use the top-right close button, or press Escape to stop playback and return to the conversation.
- **Reduced motion** — respects the operating system's reduced-motion preference and the Motion Switch plugin; a static visualizer is shown without an animation loop when motion is disabled.

![Copilot Voice 1.7.0 dedicated deep-blue playback screen with a gold-rimmed circular visualizer and current chat and speech model labels](https://raw.githubusercontent.com/Tiderecmyk/obsidian-copilot-voice/main/docs/images/playback-screen.png)

*The dedicated playback screen in Copilot Voice 1.7.0. The gold-rimmed circle shows the playing state; the labels below identify the current Copilot chat model and speech engine/model. With reduced motion enabled, the same screen uses a static visualizer and runs no animation loop.*

## Existing features

- **Read replies aloud** — per-reply speaker button and optional auto-read; choose free Microsoft Edge neural voices or your own ElevenLabs voices.
- **Voice input** — microphone button next to the Copilot send button; transcribe with local whisper.cpp or ElevenLabs Scribe, then insert or auto-send.
- **Call mode** — continuous hands-free conversation with silence detection, streaming read-aloud, barge-in, short-answer hints, and optional hiding of reasoning/tool activity.

## Requirements

- Obsidian desktop ≥ 1.7.0 (tested on 1.10.6, Windows)
- Copilot for Obsidian plugin (tested with 4.2.0)
- Optional: ElevenLabs API key; optional: whisper.cpp + GGML model for local transcription

## Install or update

Community plugin users can update from **Settings → Community plugins** after the directory picks up this release. For manual installation, copy `main.js`, `manifest.json` and `styles.css` into `<your-vault>/.obsidian/plugins/copilot-voice/`, then reload Obsidian.

---

## 中文更新说明（1.7.0）

- 新增 Copilot 面板内的独立深色语音播放页，不透明背景不再被正文干扰。
- 新增金边大圆环、72 根动态声波线与微粒；圆下显示当前聊天模型和语音引擎/模型。
- 点击圆环、右上角关闭按钮或按 Esc 均可停止并返回对话。
- 支持系统“减少动态效果”和 Motion Switch；关闭动效后显示静态圆环，不运行动画循环。
- 保留回复朗读、自动朗读、语音输入和连续通话等全部既有功能。
