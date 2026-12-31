# Flow Studio

Chrome extension for a local story production workflow using ChatGPT or Claude, ElevenLabs, and Google Flow.

## Install

1. Open `chrome://extensions`, enable Developer mode, and load this folder unpacked. Reload the extension after editing its files.
2. Disable “Ask where to save each file before downloading” in Chrome's download settings if you want unattended downloads.
3. Open the extension side panel and keep it open during generation and export.

## Story Studio

1. Enter a unique project title, choose the writer, media type and aspect ratio. Generate the Markdown script. The extension activates an existing writer tab or opens one. The extension saves `script.md` with an introduction and conclusion.
2. Generate audio. The extension activates or opens ElevenLabs. The saved script is split into chunks of at most 5,000 characters. Each chunk is saved locally and downloaded. The extension also creates `audio/narration.wav` and `transcript.srt`.
3. Timestamps are estimated from the audio's duration and quiet passages using the known narration text. Review them for accuracy. You can import corrected SRT or VTT subtitles. An optional free transcription site is [Esolab](https://esolab.co.jp/en/tools/transcribe/).
4. Generate scenes. The extension switches to the selected writer. The writer receives 20 timed narration segments and instructions for consistent character appearances. The validated result is saved as `scenes.json`.
5. Choose **Generate on active Flow tab + export**. The extension activates or opens Google Flow. The queue generates and saves each scene, then renders a WebM with the narration. Individual scene clips with audio are saved under `clips/`. Images are held for their assigned scene duration. Video clips are muted and looped as needed.

The export runs in real time and requires the side panel to remain open. Rendering uses WebM, not MP4. Timestamp estimates are not speech recognition and may need correction. Site changes, sign-in requirements, and browser download settings can affect automation.

## Local storage

Project scripts, subtitles, scene JSON, audio chunks, generated visuals, and rendered clips are kept in the extension's IndexedDB on this computer. Enter the exact project title and select **Load local project** to restore saved project text. Media is also downloaded under `Downloads/<title>/`. Browser profile deletion or extension removal can erase the local library, so retain Downloads as a backup. The extension uses Chrome's available storage and disk space.

## Flow Queue

The separate Flow Queue accepts a JSON array or an object containing `title`, `type`, and `scenes`. Each scene needs a scene number and prompt. It supports retries, configurable timing, stopping, and restarting from a scene number. Starting the queue activates or opens Google Flow. Stop targets the running Flow tab even if another tab is active.

## Tab switching

The extension reuses matching tabs in the current Chrome window, preferring the active or most recently accessed match. If none exists, it opens the site's home page. Sign-in may be required before retrying an action. Keep the side panel open during long-running operations.
