# Flow Studio

A Chrome extension and local Node.js companion for a resumable Claude → ElevenLabs → Google Flow video production workflow. Claude determines the number of narration chunks and visual scenes from the story.

## Setup

1. Install Node.js 20 or newer and FFmpeg with `ffmpeg`, `ffprobe` and H.264 encoding. The subtitles filter is optional. On macOS, Homebrew's `brew install ffmpeg` is one option.
2. From this project folder, run `node companion/server.js`. Keep the process running. It creates `youtube-automation/` inside the project folder and prints a pairing token. Set `FLOW_STUDIO_HOME` before starting to choose another writable directory.
3. Open `chrome://extensions`, enable Developer mode, and load or reload this folder unpacked. Open the extension side panel.
4. In **Story Studio**, paste the pairing token and click **Connect**. The companion listens only on `127.0.0.1:8765`.
5. Sign in to Claude, ElevenLabs and Google Flow if using browser mode. In Flow, open a project and use the image or video generation controls. Turn off Flow Agent if those controls are hidden. Choose a voice in ElevenLabs. Optionally enter its visible name under **Voice and generation settings** to verify the selection.

### Optional official APIs

The companion uses the browser for Claude and ElevenLabs unless their respective environment variables are configured at startup. API usage can incur charges.

- Claude requires `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` set to a model available to your account.
- ElevenLabs requires `ELEVENLABS_API_KEY` and a voice ID in the project settings. Voice settings are sent with every request. The timestamped speech endpoint supplies alignment when available.

Keep API keys in the companion's environment. They are never stored in the extension or project files. Restart the companion after changing environment variables.

## Run a project

1. Enter a title and story description. Set the aspect ratio, voice, and expected Flow clip length.
2. Choose **Images** (the default), **Video**, or **Mixed**. Set the target seconds per visual as a pacing guide. Edit the three prompts under **Editable master prompts** if desired, keeping their placeholders.
3. Click **Run / resume project**. Keep the side panel open while it orchestrates the work.
4. Claude creates the complete story, saved and read back as `story.md`. A separate prompt creates a dynamic breakdown, saved and read back as `scenes.md`.
5. Narration chunks are generated sequentially. The companion normalizes each to WAV and measures its duration. Scene boundaries use ElevenLabs alignment when available and proportional estimates otherwise.
6. Claude plans visual shots for each measured audio chunk. Long scenes can contain multiple shots. Flow generates them sequentially and the **Visual timeline** displays their order and timing. Image shots remain on screen for their assigned duration. Video shots use additional clips when needed. The companion assembles the video with narration, optional subtitles, fades, and any supplied music or sound effect. Subtitles are burned in when the FFmpeg subtitles filter is available, and otherwise included as a selectable MP4 track.

Review `output/final.mp4`. Browser UI changes, authentication, CAPTCHAs and platform limits may require intervention. The extension does not bypass them. Browser-mode voice checking uses the visible voice label. API mode provides more reliable voice settings and alignment.

## Persistence and recovery

The companion directory contains `prompts/`, `memory/`, `config/` and `projects/<id>/`. Each project contains its Markdown files, `project-state.json`, `audio/`, `images/`, `videos/`, `subtitles/`, `assets/`, `logs/` and `output/` as stages complete. Visual plans and `assets/visual-timeline.json` are saved for resuming. Visual settings are locked once planning starts.

Select a saved project and click **Run / resume project** to continue. Completed files are checked and reused. **Pause** and **Stop** take effect at the next operation boundary. An FFmpeg job may continue on the companion while the panel is paused.

If a request was interrupted after submission and no output can be recovered, the workflow stops for review. Check the website for a completed generation before using **Reset item for retry** with its ID from `project-state.json`. Retrying can consume credits. Use `story`, `scenes`, `render`, a chunk ID, or a video-part ID. Completed stories and scene plans require a new project to change.

Optional music and a start sound effect can be uploaded under **Optional audio assets**. Only use assets you have permission to use. Music volume is capped at 0.3. Saved character/style references can be reused through the settings checkbox.

## Development

Run `node --test tests/*.test.js` for the dynamic-plan and local companion integration tests. The companion test uses a temporary loopback port and directory. Full browser automation and FFmpeg rendering require the corresponding services and tools on the host.

## ElevenLabs browser downloads

If the browser cannot read a generated audio URL, the extension uses the generated version’s Download button and imports the completed audio from Chrome’s Downloads folder into the project. On resume it first attempts to recover the current matching version without generating it again. Chrome must download into the local Downloads folder, and the ElevenLabs version must expose a labeled Download button. Check the current version before resuming an interrupted chunk.
