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

### New-project video length

When **New project** is selected, choose **Short · 1 minute**, **Mid-length · 5 minutes** (default), **Long · 10–15 minutes**, or **Custom minutes** (0.5–180). Shorts default to 9:16. Create project saves the preset and target/range in seconds as `videoLength`; saved projects show a read-only summary. Existing projects retain their original behavior. The target guides story and scene planning; actual audio timing determines the final runtime. MongoDB context and new task provenance include the saved target, and R2 restoration preserves it.

### Narration timing and generated-video recovery

Claude receives the saved runtime target. Before any visual task exists, the Python companion fits modest narration differences with a pitch-preserving 0.8–1.25× tempo adjustment into separate WAV files, scales alignment timestamps, and retains the original audio. Larger differences stop for review before generating visuals. Long videos already inside the selected 10–15 minute range retain their measured duration. Completed or unconfirmed visual work freezes the established audio timing; no existing clips are reset to force a new runtime.

`assets/timing-report.json` records target versus measured narration, chunk/scene boundaries, frames and visual coverage. Assembly rejects gaps or coverage mismatches, and final output is checked against narration with a 0.2-second container/encoder tolerance. Timed-copy receipts, source references, alignment, timing reports and final timing are included in MongoDB project context/R2 sync.

Generated Flow media is downloaded through the extension context for supported Google media hosts, with the page reader retained as a fallback. A reference is staged in the generating Chrome profile before downloading; downloaded bytes stay staged until the companion confirms storage. Resume in that profile retries the transfer without generating a second clip. Signed media URLs and browser credentials are not added to shared project storage. Expired URLs or missing profile staging require importing the correct provider download.

For a clip already generated before this recovery support, download the correct clip in Flow, open Recovery, enter its interrupted item ID, choose **Existing Flow video for this item**, then **Import video for this item** and resume. This verifies and attaches the clip while keeping prior completed assets. Restart the Python companion, reload the extension and refresh Flow after upgrading; the adapter refuses an obsolete content script to prevent duplicate listeners/submissions.

For videos, Story Studio uses the generated clip's own **Download → Original size** control as its primary transfer path. It verifies the selected editor against the saved submitted prompt and editor asset path, allowing Flow to replace preview blob URLs or retain hidden preview videos. It records a download capture before clicking, excludes prior/unrelated downloads, rejects ambiguous matches, waits for Chrome to mark the download complete, and verifies the video through FFprobe before importing it. Pending captures remain recoverable on resume in that profile. The Python companion must also be updated to provide the native-video import endpoint. Refresh an older Flow tab after reloading the extension; it must not retain the previous content-script listener.

Video downloads now use the icon as the primary path. Flow may replace the gallery preview URL when the editor opens and retain hidden previews; Story Studio matches the exact submitted prompt or a previously verified editor asset path instead. It retries an interrupted transfer from the matching editor on resume. Reload the extension and refresh Flow once to activate content-script version 6.

If Flow reports that a result was blocked under its child-safety rules, Story Studio records the task as blocked and stops automatic generation and download attempts. Review the provider notice and use Send feedback if you believe it is an error. The extension does not change prompts in response to this block or override the provider's decision.

### Scene prompt repair and recovery

After restarting the Python companion, reloading the extension and refreshing the Claude and Flow tabs, open **Scene Recovery** and load the selected unlocked project. Automatic format repair is off for existing projects until enabled. Save the on/off setting, maximum Claude operations per scene (0–5), and whether independent scenes should continue while others need review.

Only an explicit format, length or unsupported-syntax diagnosis can invoke Claude repair. Content/safety blocks and ambiguous prompt rejections require manual/provider review; credits, network failures and uncertain submissions retain the existing recovery path. Safety blocks cannot be reclassified through these repair controls. Story Studio never rewrites and retries a safety-blocked prompt.

**Queue Claude format repair** reserves a repair on Run / resume. **Save edited repair** creates a draft, and **Apply saved repair** queues it for a new attempt. **Regenerate this scene** queues a completed task after confirmation, retains its previous file and receipt, and uses a new attempt filename. Stop production before editing settings or drafts. The editable master is `scene-prompt-refinement.md` in **Prompt History**; keep `{{context}}`. Each Claude call pins the active master version and receives the saved story, scene, exact narration, neighboring scenes, characters, style and clip duration.

The backend retains immutable repair operations, original/revised prompts, rejection reasons and successful version/asset references in `assets/scene-refinements.json`. The existing encrypted MongoDB context and verified R2 snapshot carry this journal and its files to another device. Stable project-relative asset references resolve through that snapshot's permanent object manifest; presigned URLs are not saved in the history. A reserved Claude operation with an uncertain result is not blindly repeated: a saved per-operation response is recovered, otherwise review is required. Independent scenes can continue; connected clips wait for their predecessor, and final assembly stops until every required narration window has footage. No placeholder footage or silent timing gaps are inserted.

### View saved cloud project context

Unlock a project in Studio, open **Project Context**, then choose **Load cloud context**. Browse the overview, stored story/scenes, settings, master prompt versions, workflow state, assets, generation history and full redacted context. **Download context JSON** exports the displayed metadata and file references. Media previews remain available in Cloud Storage.

The viewer reads the verified saved cloud revision through the existing authorized storage API. Pending local edits appear after sync; viewing does not upload, edit, or resume the project. Script previews are bound to the displayed revision and request a reload if that revision changes. Password records and credential fields remain excluded by backend redaction.

### Edit cloud preferences and preview media

In **Project Context → Settings**, use **Load settings editor**, edit an available preference, then **Save settings to cloud**. Stop production first. Stale changes and active sessions are rejected. The backend updates only supported preferences and waits for verified MongoDB/R2 sync; audio/image/video receipts, task progress, attempts and render records stay intact. Voice fields lock after narration starts, visual preferences lock after planning starts, rendered-output preferences lock for an existing render, and the creation-only video-length target stays fixed.

In **Project Context → Master prompts**, use the existing versioned prompt editor. Saving adds a version; it does not recreate completed scripts, audio or scenes. Older versions and generation bindings remain available. Future generation uses the selected active template.

**Project Context → Assets** now includes a searchable media library with image, video and audio filters, on-demand previews, playback controls and downloads. Cloud Storage and Local Storage also have a media-preview browser. Cloud previews stay bound to their displayed revision. Navigation is grouped into Create, Project & Media, and Tools & Help; overview cards, readable scenes, task rows and activity lists replace raw metadata in the main project views. Full context remains available for advanced inspection.

### Reliable downloads, writer completion and Chrome profiles

Upgrade after stopping production: restart the Python companion, reload Story Studio in every participating Chrome profile, and refresh the Claude/ChatGPT, ElevenLabs and Flow pages. The additive SQLite version 4 migration takes a database backup before adding the profile registry; existing project checkpoints and media stay in place.

**Profiles → Register / refresh this profile** registers that extension instance with the shared local companion. Pair each instance with the same companion and unlock the same project in each profile. Give instances names, permit their platforms, set priorities and save. Open and sign in to the required platform tabs yourself; tabs can be in any window of that profile. Enable **Coordinate profiles for this project**, choose preferred profiles or automatic eligible selection, then save routing. Coordination is opt-in; existing projects retain their previous execution path until enabled.

The backend assigns unsubmitted stages atomically using bounded polling, alarms and heartbeats. Visual planning is a separate writer stage when coordination is enabled, so narration, planning and Flow can use different authorized instances. A submitted or uncertain generation stays pinned to its original profile until reconciled. Disconnected profiles are excluded from new assignments. Manual reassignment applies only before submission. Profile configurations and assignment history use the existing encrypted MongoDB project context/R2 snapshot; live sessions, installation proofs and cookies are not shared. Profiles on another device must register with that device's companion after cloud restore; this does not make Chrome tab APIs cross profile/device boundaries.

Credits and login status are not inferred from tab presence. Explicit credit/rate/account restrictions pause the provider and require resolution/confirmation in the original profile, rather than account rotation. Gemini currently has tab detection only and is excluded from automated dispatch. Claude and ChatGPT writing are supported; the writer can be selected in Project Context settings before story generation starts.

Flow now retains the exact editor link/asset identity before navigating, re-finds matching gallery links across DOM/preview URL changes and refuses ambiguous matches. Known output transfers receive bounded recovery attempts without another generation submission. Per-task identity receipts are included in project storage. Unresolved transfers defer connected clips while independent scenes can continue; final assembly still requires complete coverage. Full page navigation and missing receipts have bounded watchdogs.

Writer text and Markdown use the same visible assistant response root. Streaming state is scoped to that turn, unrelated articles are excluded, conversation changes stop capture, and completed response uploads retry the same bytes. Visual-planning responses are retained by chunk, preventing a later chunk's response from replacing recovery evidence. Known pre-submission failures remain pending, and logs explain response size, streaming, saving and transition. Companion calls have deadlines; pending cloud jobs and uncertain provider submissions are preserved for receipt recovery instead of blindly replaying generation.
