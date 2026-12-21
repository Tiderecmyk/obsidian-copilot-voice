# Release checklist — Copilot Voice 1.7.0

Copilot Voice is already published in the [Obsidian Community directory](https://community.obsidian.md/plugins/copilot-voice). According to the [official update guidance](https://docs.obsidian.md/plugins/releasing/submit-plugin), an already listed plugin only needs a new GitHub release; it does not need to be submitted again.

## Repository

- Public repository: https://github.com/Tiderecmyk/obsidian-copilot-voice
- Default branch: `main`
- Plugin ID: `copilot-voice`
- Release tag: `1.7.0` (exactly matches `manifest.json`; no `v` prefix)
- Required individual release assets: `main.js`, `manifest.json`, `styles.css`
- Release description: contents of `RELEASE_NOTES.md`

## 1.7.0 changes

- Dedicated opaque voice playback screen inside the Copilot panel.
- Large gold-rimmed circular visualizer with current chat model and speech model labels.
- Click the circle, close button, or press Escape to stop and return.
- Reduced-motion support and no animation loop while idle.

## Validation completed before upload

- `manifest.json` and `versions.json` parse without BOM; version `1.7.0` maps to minimum Obsidian `1.7.0`.
- Plugin ID is lowercase/hyphenated, does not contain `obsidian`, and does not end with `plugin`.
- Description is 201 characters (maximum 250), ends with a period, and contains no emoji.
- `isDesktopOnly` is `true` because the plugin uses Node.js APIs.
- `main.js` is readable, unminified JavaScript and passes `node --check`.
- Local offline tests: 197 passed, 0 failed.
- Public-source baseline tests: 38 passed, 0 failed; public-source visualizer tests: 21 passed, 0 failed.
- Runtime release assets contain no personal filesystem paths, GitHub tokens, ElevenLabs API keys, private default voice ID, or `data.json`.

## Public-build defaults

- Diagnostic log uses `copilot-voice.log` in the operating system's temporary folder.
- Whisper executable and model paths are empty; each user configures their own paths.
- Microsoft Edge is the default read-aloud engine so the plugin works without an API key.
- The default ElevenLabs voice ID and API key are empty.

## After publishing

1. Verify the three release assets download successfully and match the validated local release files.
2. The Community directory checks for new releases periodically. If necessary, the signed-in owner can open the plugin management page and select **Check for new releases**.
3. Confirm that the directory lists version `1.7.0` and that its release feed contains `release:plugin:copilot-voice:1.7.0`.
