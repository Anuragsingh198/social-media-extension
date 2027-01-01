# Story Studio

A Chrome extension and local Python FastAPI companion for a resumable Claude → ElevenLabs → Google Flow video production workflow. Claude determines the number of narration chunks and visual scenes from the story. The previous Node companion remains available for compatibility and rollback.

## Setup

1. Install Python 3.11 or newer and FFmpeg with `ffmpeg`, `ffprobe` and H.264 encoding. Keep Node.js 20+ installed for encrypted cloud backups. The subtitles filter is optional. On macOS, Homebrew's `brew install ffmpeg` is one option.
2. From this project folder, create `.venv` with `python3 -m venv .venv`, then install `apps/backend/requirements.lock.txt` using `.venv/bin/python -m pip install -r apps/backend/requirements.lock.txt`. Run `.venv/bin/python companion/server.py` and keep it running. It reuses `youtube-automation/` and the existing pairing token. Set `FLOW_STUDIO_HOME` before starting to choose another writable directory. See [switching from Node](docs/python-backend.md) before replacing an existing process.
3. Open `chrome://extensions`, enable Developer mode, and load or reload this folder unpacked. Open the extension side panel.
4. In **Story Studio**, paste the pairing token and click **Connect**. The companion listens only on `127.0.0.1:8765`.
5. Sign in to Claude, ElevenLabs and Google Flow if using browser mode. In Flow, open a project and use the image or video generation controls. Turn off Flow Agent if those controls are hidden. Choose a voice in ElevenLabs. Optionally enter its visible name under **Voice and generation settings** to verify the selection.

### Optional official APIs

The companion uses the browser for Claude and ElevenLabs unless their respective environment variables are configured at startup. API usage can incur charges.

- Claude requires `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` set to a model available to your account.
- ElevenLabs requires `ELEVENLABS_API_KEY` and a voice ID in the project settings. Voice settings are sent with every request. The timestamped speech endpoint supplies alignment when available.

Keep API keys in the companion's environment. They are never stored in the extension or project files. Restart the companion after changing environment variables.

With the updated Python companion, workflow scheduling runs in the backend and browser actions run in the extension worker. Closing the panel keeps the run active. Use **Switch to this profile and resume** in another paired, unlocked profile for a checkpointed handoff. Keep the companion and required Chrome profile/service tabs running. See [activation, recovery and compatibility](docs/backend-workflows.md).

## Cloud sync across devices

MongoDB Atlas and private Cloudflare R2 are supported. A private `.env` template is provided by `.env.example`; the companion loads `.env` at startup. Direct mode connects trusted devices without a separately hosted coordinator. Use **Cloud backup and restore** to back up an unlocked project, then list and restore it on another configured device with its original project password. Existing local projects are not uploaded automatically. See [setup, restore and safety behavior](docs/cloud-sync.md).

## Run a project

1. Enter a title and story description. Set the aspect ratio, voice, and expected Flow clip length.
2. Choose **Images**, **Video** (the default for new projects), or **Mixed**. Set the target seconds per visual as a pacing guide. Edit the three prompts under **Editable master prompts** if desired, keeping their placeholders.
3. Click **Run / resume project**. Keep the side panel open while it orchestrates the work.
4. Claude creates the complete story, saved and read back as `story.md`. A separate prompt creates a dynamic breakdown, saved and read back as `scenes.md`.
5. Narration chunks are generated sequentially. The companion normalizes each to WAV and measures its duration. Scene boundaries use ElevenLabs alignment when available and proportional estimates otherwise.
6. Claude plans visual shots for each measured audio chunk. Long scenes can contain multiple shots. Flow generates them sequentially and the **Visual timeline** displays their order and timing. Image shots remain on screen for their assigned duration. Video shots use additional clips when needed. The companion assembles the video with narration, optional subtitles, fades, and any supplied music or sound effect. Subtitles are burned in when the FFmpeg subtitles filter is available, and otherwise included as a selectable MP4 track.

After production completes, use **Watch video** under **Finished video** in Story Studio to play or seek through `output/final.mp4`. Select an existing unlocked project to access its finished video. **Save video** downloads the loaded preview. The video loads on demand and may take time for large files.

Browser UI changes, authentication, CAPTCHAs and platform limits may require intervention. The extension does not bypass them. Browser-mode voice checking uses the visible voice label. API mode provides more reliable voice settings and alignment.

### Narration-aligned images and animation

Select **Video** for animation. New projects default to Video and a 10-second visual target. The scene and visual prompts request connected action, camera, character, environment and lighting details. Video clips cover at most 10 seconds each. A 35-second shot can therefore be planned as 10 + 10 + 10 + 5 seconds.

Select **Images** to generate stills. Each new still is held for its assigned narration window, up to the selected target (maximum 10 seconds). Prompts describe the specific visible moment, pose, setting and composition. Select **Mixed** to let Claude choose images or video for each shot. Both modes use the same narration timeline and continuity details. Previously completed images are reused when resuming older projects.

The extension saves per-chunk `assets/clip-plan_<chunk>.json` files with projected and completed visuals, media types, narration, timestamps, 30 fps frame boundaries, prompts and continuity details. Actual Flow video output may be shorter than requested. In that case the extension adds a continuation clip to cover the remaining audio. Timing uses ElevenLabs character timestamps when available and estimates otherwise. Connected sequences avoid fades between their visuals.

Existing completed assets and saved plans remain in use. Text instructions guide visual consistency. Flow can still change character appearance between independently generated clips.

## Persistence and recovery

The companion directory contains `prompts/`, `memory/`, `config/` and `projects/<id>/`. Each project contains its Markdown files, `project-state.json`, `audio/`, `images/`, `videos/`, `subtitles/`, `assets/`, `logs/` and `output/` as stages complete. Visual plans and `assets/visual-timeline.json` are saved for resuming. Visual settings are locked once planning starts.

Select a saved project and click **Run / resume project** to continue. Completed files are checked and reused. **Pause** and **Stop** take effect at the next operation boundary. An FFmpeg job may continue on the companion while the panel is paused.

**Stop** interrupts the current browser wait, saves the checkpoint and releases the project lock. Keep the panel open until it reports that stopping is complete. A generation already submitted to a website may continue there. Interrupted audio or visuals are retained for recovery before retrying. An official API request or render already in progress may finish before the companion can safely release the lock.

To switch Chrome profiles, connect to the same companion and unlock the saved project. Click **Switch to this profile and resume**. It requests a stop from the previous local session and waits for the checkpoint and lock release. If the previous session is unresponsive, the panel offers a confirmed force release. Use that only after closing the previous session. Unsaved or submitted generations may need recovery. Cloud-linked projects must finish syncing before the switch can proceed.

If a request was interrupted after submission and no output can be recovered, the workflow stops for review. Check the website for a completed generation before using **Reset item for retry** with its ID from `project-state.json`. Retrying can consume credits. Use `story`, `scenes`, `render`, a chunk ID, or a video-part ID. Completed stories and scene plans require a new project to change.

Optional music and a start sound effect can be uploaded under **Optional audio assets**. Only use assets you have permission to use. Music volume is capped at 0.3. Saved character/style references can be reused through the settings checkbox.

## Project access across Chrome profiles

To create a password for an existing project, select it under **Saved project**, enter a password of at least 12 characters, and click **Set password for selected project**. This action appears for projects without a password. If the project is already protected, enter its password and click **Unlock selected project**. For a new project, select **New project**, enter its title, story description and password, then click **Create project**. The eye button shows or hides the password while you type. Save the password securely yourself. It cannot be displayed or recovered after submission.

Create a project with a password of at least 12 characters. The companion generates a unique project ID and stores the password verifier separately from the project files. Select the project in another Chrome profile, pair that profile with the same running companion, then enter the project password and click **Unlock selected project**. Use **Run / resume project** to continue from saved checkpoints. Sign in to the authorized Claude, ElevenLabs and Flow accounts in that profile as needed. Browser sessions and account credentials are never copied by the companion. Follow each service's usage policies.

All profiles paired to the same companion use the same storage directory. Set `FLOW_STUDIO_HOME` to a dedicated local directory if you want storage outside the repository. Existing projects can be protected with **Protect selected project**. Legacy projects remain accessible to paired profiles until protected. Project prompts and character profiles are saved with the project. Passwords are hashed using scrypt with a random salt; unlocked sessions are held in companion memory and expire after 12 hours or a restart. Local project files are readable by users with filesystem access. Protect the directory using OS permissions and disk encryption. Keep the pairing token private.

## Storage

MongoDB and Cloudflare R2 provide cloud sync. Google Drive integration has been removed. Existing local projects, credentials and previously created backups are retained. See [cloud sync](docs/cloud-sync.md).

## Development

The approved migration is tracked in [the proposal](docs/refactor-proposal.md) and [implementation progress](docs/implementation-progress.md). The panel now uses React, TypeScript, Vite and Tailwind CSS with the existing automation modules and compatible FastAPI backend. Existing project files remain in their original locations. `node scripts/verify-existing-projects.js` performs a read-only inventory check.

The Python companion now persists metadata and checkpoint history in `config/state.sqlite3` under the configured storage root. Existing JSON checkpoints remain compatible and media stays in place. The current workspace's three projects have been imported with a verified backup. See [SQLite migration and recovery](docs/sqlite-migration.md) for dry-run inspection, import, export and rollback commands. `npm run test:backend` tests both companion implementations and the SQLite recovery paths.

The packaged React files in `ui/` are included, so reloading the existing unpacked extension activates the interface without a build step. Keep the same extension directory to preserve its identity and access to profile-local staging. Finish or stop an active workflow before reloading. Start the Python backend with `.venv/bin/python companion/server.py` after stopping the old companion.

For UI development, use Node.js 20.19+ or 22.12+ and run `npm ci`, followed by `npm run build`. This type-checks the TypeScript components and builds the packaged panel. `npm run dev` watches and rebuilds the UI without a development server. Reload the panel after changes. `npm test` runs the existing Node tests. `npm run test:ui` runs isolated browser tests using an installed Google Chrome and simulated services. These tests do not use saved projects or generation credits.

React components live in `apps/extension/src/ui/`. A compatibility bridge loads the existing workflow modules once after the form controls mount. The mounted form subtree keeps native values and handlers stable while React renders live task progress. The previous interface remains available at `panel-legacy.html` for recovery. This phase does not change the storage schema, credentials or cloud configuration.

The extension checks the companion protocol on every connection. If it reports an outdated companion, pause the project and stop the existing companion with Ctrl+C in its terminal. Start `.venv/bin/python companion/server.py` with the same environment variables and storage directory, then reconnect. Reloading Chrome alone does not restart the backend.

Run `node --test tests/*.test.js` for the dynamic-plan and local companion integration tests. The companion test uses a temporary loopback port and directory. Full browser automation and FFmpeg rendering require the corresponding services and tools on the host.

## ElevenLabs browser downloads

If the browser cannot read a generated audio URL, the extension uses the generated version’s Download button and imports the completed audio from Chrome’s Downloads folder into the project. On resume it first attempts to recover the current matching version without generating it again. Chrome must download into the local Downloads folder, and the ElevenLabs version must expose a labeled Download button. Check the current version before resuming an interrupted chunk.

### MongoDB context and prompt history

For cloud-linked projects, MongoDB now stores encrypted committed project context and immutable master prompt versions, alongside the verified R2 snapshot. Project loading checks the committed revision and refreshes an unchanged local cache; conflicting local changes are retained for review. With cloud configured, Run migrates an unlocked protected local project before starting browser generation. Startup does not upload existing projects. Keep the original project password for restoration on another device.

Select and unlock a project, open **Prompt History**, then **Load prompt history**. Edit a template and **Save as new version**, **Activate selected version**, or **Restore saved default**. Existing Save master prompts also records versions. Stop production before editing. New submissions retain their master-version references and settings; completed audio/images remain completed, and legacy attempts are not assigned invented history. See [migration details](docs/centralized-storage-plan.md).

Stop any production run, restart `.venv/bin/python companion/server.py` with the same `.env` and storage directory, then reload this unpacked extension to activate the new controls.
