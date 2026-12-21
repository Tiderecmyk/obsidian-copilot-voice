# Changelog

All notable changes to **Copilot Voice** are documented here. Versions follow [Semantic Versioning](https://semver.org/).

## 1.7.0 — 2026-12-20

### Added

- Dedicated voice playback screen inside the Copilot panel, with an opaque deep-blue background so chat text no longer shows through.
- Large gold-rimmed circular voice visualizer with 72 animated rays and subtle particles; animation stops when idle.
- Current Copilot chat model and active speech engine/model are shown below the visualizer.
- Stop playback and return to chat by clicking the circle, using the close button, or pressing Escape. Reduced-motion preferences and the Motion Switch plugin are respected.

## 1.6.0 — 2026-12-18

- Call mode: optional "short spoken answer" hint appended to voice messages (tells the model to reply in a few spoken sentences, without tools or visible reasoning). Text, on/off toggle and content are configurable in settings.
- Call mode: while a call is active, reasoning blocks and tool-call cards in the chat view are hidden so only the reply text remains visible (restored after hanging up). Toggle in settings.

## 1.5.2 — 2026-12-18

- Microphone diagnostics: a notice is shown immediately when the microphone track reports `muted`, and when a listening call receives digital silence for 5 seconds, with a hint to check the system input level / hardware mute key.

## 1.5.1 — 2026-12-18

- Call-mode stability fixes and diagnostics for microphone acquisition errors (`NotReadableError`).

## 1.5.0 — 2026-12-18

- **Call mode**: click 🎤 to start a hands-free, continuous voice conversation. The microphone stays open, silence ends your turn, new replies are spoken while they are still being generated (streaming text-to-speech), and speaking during playback interrupts the voice (barge-in). Click 🎤 again to hang up; 60 seconds of silence also ends the call.
- New settings: call mode, streaming read-aloud, barge-in.

## 1.4.0 — 2026-12-18

- **Voice input**: a 🎤 button is added next to the Copilot send button. Click it, speak, and the recording ends automatically after a short silence (configurable); the audio is transcribed and inserted into the Copilot input box (optionally sent automatically).
- Speech-to-text engines: local **whisper.cpp** (`whisper-cli.exe`, free/offline) or **ElevenLabs Scribe** (`scribe_v1`, uses the ElevenLabs API key and credits).
- New settings: speech-to-text engine, Whisper path/model, recognition language, auto-send, silence timeout, continuous mode.
- New commands: start/stop voice input.

## 1.3.0 — 2026-12-18

- New **My voices** dropdown in settings, populated from your ElevenLabs account (non-preset voices) with a refresh button; manual Voice ID field kept as a fallback.

## 1.2.0 — 2026-12-18

- ElevenLabs replies are split into shorter chunks at sentence boundaries, and the next chunk is synthesized while the current one plays, so speech starts sooner and pauses between chunks are removed.
- New optional **tone prefix** setting (e.g. `[softly]`, `[whispers]`) prepended to every spoken text (supported by `eleven_v3` / `eleven_v4`).

## 1.1.0 — 2026-12-18

- Added **ElevenLabs** as a read-aloud engine: custom and preset voices, models `eleven_v4`, `eleven_v3`, `eleven_multilingual_v2`, `eleven_v4_turbo`, stability/similarity controls, voice preview button.

## 1.0.0 — 2026-12-18

- Initial release: read Copilot chat replies aloud with Microsoft Edge neural voices (free), per-reply 🔊 button, auto-read of new replies, voice/speed/pitch settings, voice list refresh, speak/stop commands.
