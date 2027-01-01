# Story Studio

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

To switch Chrome profiles, connect to the same companion and unlock the saved project. Click **Switch to this profile and resume**. It requests a stop from the previous local session and waits for the checkpoint and lock release. If the previous session is unresponsive, the panel offers a confirmed force release. Use that only after closing the previous session. Unsaved or submitted generations may need recovery. Drive-linked projects must finish syncing before the switch can proceed.

If a request was interrupted after submission and no output can be recovered, the workflow stops for review. Check the website for a completed generation before using **Reset item for retry** with its ID from `project-state.json`. Retrying can consume credits. Use `story`, `scenes`, `render`, a chunk ID, or a video-part ID. Completed stories and scene plans require a new project to change.

Optional music and a start sound effect can be uploaded under **Optional audio assets**. Only use assets you have permission to use. Music volume is capped at 0.3. Saved character/style references can be reused through the settings checkbox.

## Project access across Chrome profiles

To create a password for an existing project, select it under **Saved project**, enter a password of at least 12 characters, and click **Set password for selected project**. This action appears for projects without a password. If the project is already protected, enter its password and click **Unlock selected project**. For a new project, select **New project**, enter its title, story description and password, then click **Create project**. The eye button shows or hides the password while you type. Save the password securely yourself. It cannot be displayed or recovered after submission.

Create a project with a password of at least 12 characters. The companion generates a unique project ID and stores the password verifier separately from the project files. Select the project in another Chrome profile, pair that profile with the same running companion, then enter the project password and click **Unlock selected project**. Use **Run / resume project** to continue from saved checkpoints. Sign in to the authorized Claude, ElevenLabs and Flow accounts in that profile as needed. Browser sessions and account credentials are never copied by the companion. Follow each service's usage policies.

All profiles paired to the same companion use the same storage directory. Set `FLOW_STUDIO_HOME` to a dedicated local directory if you want storage outside the repository. Existing projects can be protected with **Protect selected project**. Legacy projects remain accessible to paired profiles until protected. Project prompts and character profiles are saved with the project. Passwords are hashed using scrypt with a random salt; unlocked sessions are held in companion memory and expire after 12 hours or a restart. Local project files are readable by users with filesystem access. Protect the directory using OS permissions and disk encryption. Keep the pairing token private.

## Optional Google Drive backup and device switching

Drive is optional for same-device profile switching. For cloud sync, create a Google Cloud **Desktop app** OAuth client with the Drive API enabled. Set these environment variables in the terminal that starts the companion.

~~~sh
export GOOGLE_DRIVE_CLIENT_ID='your-desktop-client-id'
export GOOGLE_DRIVE_CLIENT_SECRET='your-desktop-client-secret'
export FLOW_STUDIO_VAULT_KEY='a-stable-random-secret-of-at-least-32-characters'
node companion/server.js
~~~

Generate a vault key with `openssl rand -base64 32` and store it securely. Keep it stable on that device. The companion encrypts its OAuth refresh token with this key. Never commit credentials or the vault key. The default Google scope is `drive.file`. For access to folders created by another authorized user, this scope may be insufficient. If your organization permits broader access, set `GOOGLE_DRIVE_SCOPE=full` before connecting and explicitly consent to the full Drive scope. Changing scope requires reconnecting. Use the same OAuth application on participating devices, and ensure each Google account has access to the shared folder. Full Drive access is broad and may require Google verification for distributed applications.

1. Reload the extension and restart the companion after updating code or environment variables. Open **Google Drive and project sharing**, click **Connect Google Drive**, and complete Google consent.
2. Select and unlock a protected project, then click **Create Drive folder and back up**. The folder contains encrypted content-addressed files and snapshot manifests. Project IDs and file sizes remain visible in Drive metadata. Use **Open project folder** to manage Google Drive sharing. Share the project password separately with authorized users.
3. On another device, configure and connect Drive, enter the folder ID and project password, then click **Restore project to this device**. Restore refuses to overwrite an existing local project. Select the restored project and resume.
4. During a linked run, the companion holds a Drive lock and syncs on release. Local edits made through the extension are also synced periodically when idle while the companion retains an unlocked key. **Sync now** retries explicitly. The next run pulls a newer remote snapshot if the local copy is unchanged. If both copies changed, sync stops with a conflict; retain both copies and restore the remote version into a separate storage directory for manual reconciliation.

Use **Check execution** and **Request pause** to monitor or request a pause from an authorized session. Pause takes effect at the next operation boundary. A running render finishes before the companion releases its lock. After a crash, use **Recover abandoned Drive lock** only after confirming all other devices have stopped. Retrying an uncertain generation may consume credits.

**Allow offline runs** permits a linked project to continue from the local checkpoint when Drive is unreachable. Offline runs cannot verify remote locks or prevent duplicate work on other devices. Coordinate with other users first. The companion retries sync when connectivity returns and it still has the unlocked key. After restarting, unlock and use **Sync now** if necessary. Conflicting changes are never automatically merged.

Drive snapshots are retained for recovery and can grow over time. Individual files larger than 256 MiB are currently rejected. Keep independent backups of the password and project data. The project password cannot be recovered from its verifier. Drive OAuth and multi-device behavior require a live Google account to verify in your environment.

Setup references include [Google desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app), [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), and [Drive file uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads).

## Development

The extension checks the companion protocol on every connection. If it reports an outdated companion, stop the existing `node companion/server.js` process with Ctrl+C in its terminal, start it again with the same environment variables, and reload the extension at `chrome://extensions`. Reloading Chrome alone does not restart Node.js. Pause the project before restarting the companion.

Run `node --test tests/*.test.js` for the dynamic-plan and local companion integration tests. The companion test uses a temporary loopback port and directory. Full browser automation and FFmpeg rendering require the corresponding services and tools on the host.

## ElevenLabs browser downloads

If the browser cannot read a generated audio URL, the extension uses the generated version’s Download button and imports the completed audio from Chrome’s Downloads folder into the project. On resume it first attempts to recover the current matching version without generating it again. Chrome must download into the local Downloads folder, and the ElevenLabs version must expose a labeled Download button. Check the current version before resuming an interrupted chunk.
