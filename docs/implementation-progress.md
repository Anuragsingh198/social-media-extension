# Migration implementation progress

The approved migration is in progress. Phases 0–6, including FastAPI, SQLite, backend scheduling and optional MongoDB/R2 synchronization, are implemented. All three existing projects have been imported. The existing companion process has not been interrupted. The running Python companion needs a restart to activate cloud support. The user-selected providers are MongoDB Atlas and Cloudflare R2, with direct trusted-device mode and an optional hosted coordinator.

## Existing data protection

Before changing application code, copied the existing youtube-automation directory into `.local-backups/before-phase-0-20270101T054640Z/`. Verified all 228 copied files against SHA-256 checksums. The backup is excluded from Git and its enclosing snapshot directory is accessible only to the current OS user. It includes local configuration and should remain private.

The read-only verification command is `node scripts/verify-existing-projects.js --baseline .local-backups/before-phase-0-20270101T054640Z/inventory.json`. Use `--root` or FLOW_STUDIO_HOME for a different installation directory.

At the end of module extraction, all 228 source files matched the backup inventory. Existing project JSON, passwords, output paths and asset files were not migrated or rewritten.

Used isolated workflow harnesses to reuse all 114 completed assets from the real project records, with project writes and generation requests disabled. This includes 17 completed audio chunks and 97 completed visual records. Compared both existing scene plans against the previous implementation. Parsed plans and generated scene Markdown were identical.

Existing inflight entries remain inflight until recovery establishes what happened. The completed project still has one old inflight visual record. This milestone does not infer that it needs regeneration or alter its valid final video.

## Phase 0 changes

- Added regression coverage for completed-asset reuse, missing assets, interrupted audio, verified browser audio, API uncertainty, staged visuals, upload failure, manual image import and completed render reuse.
- Removed the misplaced Flow recovery call from the audio path, which previously failed on undefined variables.
- Added staged-visual recovery in the visual path after checking for an already saved file.
- Preserved image displayDuration and other attempt metadata on manual image import.
- Corrected verified-browser audio recovery to store the normalized WAV path rather than the original compressed file path.
- Kept uncertain external submissions blocked for review. No new automatic generation retries were introduced.

The Phase 0 gate passed all 40 tests before module extraction began.

## Phase 1 changes

| Module | Extracted responsibility |
| --- | --- |
| packages/domain/src/plans.js | Story normalization, scene validation and lossless Markdown serialization |
| apps/extension/src/services/assets.js | Audio/visual reuse, recovery and generation through injected dependencies |
| apps/extension/src/adapters/browser.js | Tab selection, script injection, task IDs, Flow completion routing, interruption and lease channel |
| apps/extension/src/ui/media-review.js | Finished-video player and visual timeline presentation |
| studio-ui.js | Small composition layer for the existing panel |
| scripts/verify-existing-projects.js | Read-only stored-file and completed-asset verification |

pipeline.js now composes these modules. Existing content scripts, the background worker, companion protocol 4, IndexedDB name and local runtime directory remain compatible. Browser completion callbacks are owned by the browser adapter rather than a panel-wide flowCompletion global.

Added browser-adapter behavior tests for tab/run matching, stopped-workflow dispatch and stopping an active generation. Added a smoke test that executes the actual panel script list in order with a simulated DOM and Chrome runtime. Replaced the story/scene tests' full-panel evaluation with direct domain-module tests.

The Phase 1 automated gate passed all 46 tests. JavaScript syntax checks and git diff whitespace checks passed. pipeline.js was reduced from 1,240 to 956 lines through extraction into modules with explicit dependencies.

## Compatibility contract for subsequent phases

- Retain project-state.json version 1 and original attempt IDs until an explicit importer commits a new schema.
- Retain story.md, scenes.md and its flow-scenes-json block, prompt files and output/final.mp4.
- A completed asset is reused when its saved file exists. A missing completed file blocks recovery and does not silently reset completion.
- Audio recovery must not submit studioRunAudio or call /v1/tts. Visual recovery must not submit studioGenerateVisual.
- Explicit rejection before submission may clear an inflight entry. A transport failure after possible submission must retain uncertainty.
- Browser messages retain studioRunText, studioRunAudio, studioStop, studioGenerateVisual, studioStopVisual, recoverElevenLabsAudio and recoverStagedAsset.
- Companion requests retain X-Flow-Token, X-Project-Session and X-Project-Lease. Local and Drive access formats remain unchanged.
- Keep the extension installed at the same unpacked path during this milestone so profile-local staged assets remain accessible.

## Phase 2 React UI migration

panel.html is now the React entry page, with a packaged local JavaScript/CSS build in ui/. The manifest continues to point to panel.html in the same extension installation. The original panel is retained at panel-legacy.html. No runtime server or remote JavaScript is needed for the React UI.

New TypeScript components cover connection, projects, password controls, execution, final-video playback, timeline, recovery, prompts, audio assets, reference images, Drive sharing and activity. Tailwind CSS supplies shared spacing, typography, focus indicators and a dark teal/slate theme. The interface includes anchor navigation, live saved-task counts and individual task statuses, responsive layout and startup/error states.

A narrow compatibility bridge loads the existing workflow scripts after mounting the React controls. React owns the layout and new progress state. The existing engine continues to own native form values, handlers and preview children inside a stable memoized subtree. This is an incremental boundary for the later backend migration. It prevents UI updates from resetting entered values, project selections or file inputs. Generation, storage, file formats and Chrome automation remain with the tested existing modules.

Workflow snapshots contain project ID, status, busy state and task IDs/statuses. They exclude passwords, narration and provider keys. The pipeline emits snapshots after saved checkpoints and project selection. Progress reports saved tasks out of tasks discovered so far, without implying that the final scene count is already known.

The dependency versions are pinned in package.json and package-lock.json. npm run build passes strict TypeScript checking and bundles the UI. The build writes only ui/ and does not write to youtube-automation/. The generated UI is included so the existing unpacked installation can reload directly. Development requires Node 20.19+ or 22.12+ for this Vite release.

Verification includes all 46 Node/companion tests and eight browser tests against the actual production React bundle in isolated Google Chrome. The browser suite checks every original control ID, read-only startup, project unlock, password visibility, saved-project resume without audio/image generation, form values across progress updates, previews, 320-pixel layout, stop/checkpoint/release and prompt/voice/Drive controls. Browser tests use synthetic projects and intercepted service responses. No live provider sessions were used.

After the UI migration, all 228 files in the existing project/configuration inventory still matched the original backup. The saved 17 audio chunks, 97 completed visual entries and final video remain in their original locations. No project schema migration or generation was performed.

## Verification limits and remaining work

Phase 4 is documented in [SQLite migration](sqlite-migration.md). The actual import created a verified backup, retained all 228 original file checksums and imported all three projects with 17 completed audio chunks, 97 completed visuals and two existing uncertain entries. SQLite integrity verification passed, and a repeated import did not add revisions. The Python suite now passes 28 tests, including migration, export/crash recovery, restart persistence, access controls and schema/owner checks. The frontend suite and both companion contracts remain passing.

Phase 3 is documented in [Python backend compatibility](python-backend.md). FastAPI passed the shared Node/Python companion contract, 13 Python-specific checks and a browser resume test using a real FastAPI server with a synthetic protected project. The full UI suite passes nine browser tests, and the existing suite passes 46 tests. A disposable copy of the actual project directory preserved all 228 original file checksums and exposed all 114 completed assets through the Python API. Drive retains a local Node compatibility adapter, and live provider/Drive actions remain unverified.

The automated suite uses temporary companion files and a localhost port. DOM startup and browser dispatch are simulated. No live Claude, ElevenLabs, Flow or Drive generations were submitted. Live account behavior and browser lifecycle behavior still need validation during the later UI/backend cutovers.

Phase 5 adds durable backend scheduling and worker dispatch, documented in [backend-owned workflows](backend-workflows.md). The backend schedules stages, owns renewable leases and persists command receipts. Reopening a panel observes the same run; another unlocked profile can stop/handoff and resume with a new lease. Long browser tasks use asynchronous receipts and optional official API jobs run natively. Original recovery guards, timing algorithms and media paths are reused. Cloud synchronization remains a subsequent phase. The existing extension can use either compatible backend while the process switch is performed according to the Python backend guide.

## Phase 5 verification

The extension suite passes 49 checks. The UI suite passes ten checks, including real FastAPI/SQLite execution and panel closure with the worker in a separate browser context. All 41 Python tests pass. The scheduler tests cover protected-profile handoff, restart/disconnection, fencing, idempotent claims/completions/provider jobs, native rendering and accepted speech preservation during stop. A read-only, in-memory run of the actual completed project reused eleven audio chunks and 97 image segments with zero external generation. All 228 original files remain byte-identical and all 114 completed assets remain accessible through FastAPI on a disposable copy. The existing companion process and live service accounts were left untouched. See the activation and validation limits in [backend-owned workflows](backend-workflows.md).

## Phase 6 MongoDB/R2 cloud sync

The user replaced the earlier Supabase choice with MongoDB and requested an environment file. Added private `.env` support, a committed blank `.env.example`, pinned cloud dependencies, an optional coordinator deployment image, provider abstractions, encrypted block storage, atomic MongoDB revisions/epochs, a SQLite outbox/jobs/restore journal and React cloud controls. Existing local data and the Drive adapter remain compatible. Direct mode avoids requiring a separately hosted coordinator for personal devices; credentials stay in each trusted device's backend. Hosted mode centralizes credentials when desired.

MongoDB and R2 credentials now pass connection checks. A live synthetic project was backed up and restored through the actual providers, preserving media bytes, completion flags, uncertain entries and attempt IDs. Its cloud objects and MongoDB document were removed afterward. Existing projects were not uploaded. Real MongoDB lease/CAS tests also pass against an isolated disposable MongoDB 8 container. The ordinary backend suite passes 57 tests; two opt-in real MongoDB tests pass separately (59 with MongoDB enabled). The frontend suite passes eleven Chrome checks and all 52 extension tests pass, including cloud checkpoint receipts and authenticated project controls. Both Node and Python companion contracts pass.

All 228 original files remain byte-identical. All 114 completed assets remain readable through FastAPI in a disposable copy; the actual completed project's eleven chunks and 97 segments still reuse saved media in the read-only workflow harness. Original uncertain records remain unchanged. See [cloud setup and verification](cloud-sync.md) for activation, account trust, provider quotas and remaining limitations. The active companion was not restarted, and no real user project was uploaded or modified.

## Google Drive removal

Removed Drive controls, OAuth/sync routes, remote-lock handling and the Node/Python Drive adapters from active code at the user's request. Local monitor/pause controls remain in Production. Extracted the unchanged backup primitives into `companion/backup-crypto.js`; cloud encryption now has its own private RPC transport. MongoDB/R2 sync and recovery remain intact. Existing stored data, backups, passwords and `.env` values were not deleted. Restart the companion and reload the extension to activate the removal.

## Storage enhancement: first increment

Added dedicated How to Use, Cloud Storage and Local Storage tabs without remounting the production form. Added authenticated, redacted storage inspection, verified cloud downloads, search/type filters, selection, previews, download controls and an explicit Sync All job for this profile's unlocked projects. Per-project transfer errors are retained and reported; no real projects were automatically uploaded or deleted. Cloud manifests now record file timestamps for newly published snapshots. Local inspection remains available if cloud access is unavailable.

The full follow-up specification is staged in [centralized storage plan](centralized-storage-plan.md). Cloud-first structured context, prompt version management, dependency-aware permanent deletion/cache eviction, and Argon2id/bcrypt migration are not implemented in this increment; the UI guide states these limits. Existing password derivation and cloud backups remain compatible.

First-increment validation: 51 extension tests and twelve Chrome UI tests pass. Six added storage tests cover redaction, authorization, verified cloud downloads, successful and failed bulk transfers, and offline local inspection. The existing 57 backend tests remain passing (two optional MongoDB checks are skipped without a dedicated test database). All 228 original runtime files remain unchanged, and all 114 completed assets remain readable through the disposable-copy verification.

## Centralized storage stage 2: context authority and prompt history

Added a bounded encrypted context document to MongoDB's committed snapshot, with exact workflow state, structured project documents, immutable prompt registry/defaults, generation references and asset metadata. It shares R2 publication's existing fenced revision, durable outbox and verified receipts; old snapshots still restore and migrate on authenticated load. Cloud project loads read MongoDB first, automatically refresh a clean compatibility cache and retain conflicting local work. A lost publication response is reconciled before cloud-context loading. Protected local projects migrate before their next Run when cloud is configured. Startup and this implementation do not upload existing projects.

Added Prompt History in React with load/edit/activate/default restore and authenticated backend endpoints. Existing Save master prompts now retains versions too. New generation submissions record master version IDs/settings before the inflight checkpoint; Flow inherits its saved planner's provenance and generated prompt checksum. Historical tasks remain untracked rather than being assigned invented versions. Explicit reset counters and repeated submission records preserve retry history. Changing prompts does not invalidate completed media. Registry replacement and edits during active execution are blocked.

Kept existing access records, encryption derivation, file paths and all three existing project states unchanged. Verified 228 original files against the pre-migration backup, all 114 completed assets through FastAPI on a disposable copy, and saved workflow reuse with external generation disabled. The largest existing context compressed to about 113 KiB before asset-manifest references, within the 384 KiB envelope cap. Real MongoDB/R2 round-trip restored context, version history and media using an isolated synthetic project; its cloud objects/document were removed, and no existing project was uploaded. The running companion was left untouched.

Validation: production TypeScript/Vite build; 51 JavaScript regression tests; retained FastAPI companion HTTP contract; 13 browser tests including prompt-version restore without changing completed assets; backend tests including legacy migration, second-device refresh, conflicting edits, version pinning, stale writes and verified cloud commit. Two opt-in disposable-Mongo locking tests remain skipped by the standard suite. Activate by stopping production, restarting the Python companion with the same `.env`/storage directory, then reloading the existing unpacked extension. Full asset-level hydration/dependency invalidation and journaled deletion remain the next stage.

## Creation-only video duration targets

Added Short (1 minute), Mid-length (5 minutes), Long (10–15 minutes) and Custom (0.5–180 minutes) to both React and the compatibility interface. Controls appear only for New project; saved targets are displayed read-only. New projects persist a versioned `videoLength` object with preset/minimum/maximum/target seconds. Shorts default to 9:16 on selection; aspect ratio remains selectable before creation. Existing project checkpoints receive no duration field.

The shared workflow appends saved duration instructions to story and scene requests only when the field exists. Prompt templates and existing project narration are unchanged. Story pacing uses a language-adjustable word-count estimate; actual ElevenLabs audio remains the authoritative timeline, with existing dynamic chunks, image/video continuity and assembly behavior retained. Exact runtime is not forced by cutting narration or stretching clips.

FastAPI validates creation targets and refuses changing/removing them on later checkpoints, including adding a new target to an existing legacy project. MongoDB's committed context includes the complete target in the checkpoint, and new generation provenance captures it alongside master versions. Tests cover presets/custom validation, actual outgoing story requests, legacy request equality, cloud-context/restore persistence and real FastAPI browser creation without resetting existing media.

## Flow video downloads and durable timing

Investigated `costly-gift-priceless-letter-4f2833a1` read-only: its four saved audio chunks total 50.729834 seconds for a 60-second Short target, two images are complete and one video remains inflight. The saved log says Failed to fetch and does not establish a successful clip download or prove which network hop failed. Kept all task records, sources and generated assets unchanged. The companion is listening on port 8765; it was not restarted.

Added a scoped Google-media downloader in the MV3 worker to avoid relying exclusively on content-script CORS fetches. Local IndexedDB stores the task/output reference before downloading, then verified-type bytes before companion upload. Staging failures are surfaced; bytes are not silently discarded. Resume recovers the staged bytes or known URL without another generation. Current URLs are device/profile cache data, not cloud credentials. Added a verified manual video import for older unconfirmed tasks with no staging record. Unsupported/expired media links remain actionable recovery errors; arbitrary hosts, path escapes and HTML media responses are rejected. Updated host permissions for storage.googleapis.com and Googleusercontent media. Refresh is required for obsolete Flow content scripts.

Added creation-target-aware narration fitting before visual work exists. FFmpeg writes separate normalized WAVs using bounded atempo plus sample-level length fitting, retains raw sources, rescales alignment timestamps and records checksums/receipts for interrupted recovery. Existing visual work blocks retiming; large speed differences stop for review rather than changing the narration drastically. The fitting operation rechecks execution ownership, checkpoint and source hashes before publishing copies. Resume uses verified receipts instead of accumulating speed adjustments. Original and fitted files plus state provenance restore through the existing encrypted cloud snapshot.

The shared timeline records measured audio boundaries and target deltas. Scene gaps, overlaps and visual coverage mismatches block assembly. Final output is probed against narration before replacing the prior output, and final timing is saved as a structured asset. All reports, alignment, target/configuration and fitting references are included in MongoDB context/R2 snapshots. Existing saved outputs remain reusable. Added regression tests for failed uploads/download references, MIME/path checks, old-script rejection, verified clip import, timed copies/alignment, fitting limits, timing coverage and cross-device cloud restore.

Validation for this change: 61 JavaScript tests passed; 75 Python tests passed with two opt-in Mongo locking tests skipped; 14 browser UI tests passed; production TypeScript/Vite build and syntax/whitespace checks passed. Read-only disposable-copy verification confirmed all 264 current original files unchanged and all 120 completed assets readable through FastAPI. The saved-workflow harness reused the stalled project's six completed assets without external generation or original writes. No existing project audio, images, video, credentials or task state was rewritten during implementation. The old unconfirmed Flow clip still requires explicit attachment through the video import control; code changes alone cannot identify an unstaged prior provider output safely.

## Repeated fetch failure: confirmed provider-native recovery

Inspected the real Chrome/Flow UI. The generated clip was visible but its player showed Unable to play media. Flow's own Download media → 360p Original size succeeded; Chrome showed a completed 1,618 KB MP4. Imported that exact matching clip into `scene_003_shot_001_part_001` using the existing Recovery control. The persisted entry is now done, duration 8.042667 seconds, file size 1,657,018 bytes, and UI progress changed to Visuals 3/3 with the project paused. The four completed audio chunks and two completed images were retained. No new generation was submitted.

Added a provider-native video download fallback after extension/page fetch failure. It only clicks a control scoped to the known generated media, selects Original size rather than upscaling, correlates new Chrome downloads using a durable capture, waits for completion and imports through an authenticated FFprobe-verified endpoint restricted to Downloads. Capture IDs, interrupted downloads, ambiguous matches and differing existing outputs retain their recovery records instead of triggering generation. Signed download references remain in local profile staging, not shared context. New content-script version 5 requires refresh instead of injecting alongside an old listener.

Replaced remaining generic fetch/body-read errors with transfer/companion-specific recovery messages. The backend worker checkpoints browser-stage failure logs before its failure receipt when it still owns execution. A paused recovery checkpoint is labeled ready to resume with the previous run's error shown as historical context.

## Editor download-icon matching and Flow policy blocks

Recovered the next existing clip through Flow's visible Download media icon → 720p Original size. The correct downloaded `Woman_putting_watch_in_drawer_57ec8fbe.mp4` was verified/imported through Recovery into `scene_004_shot_001_part_001`; the UI displayed Imported video and Recovered. No generation was submitted for this recovery.

Replaced video preview-URL equality with a scoped editor matcher using the exact saved submitted prompt outside the editable composer plus a stable editor path when available. The selected toolbar can live outside the video DOM branch, and multiple hidden previews or a replaced blob URL no longer exclude it. Gallery matching refuses other image/video tiles. Video saving now uses the icon first, selects Original size, waits for the captured Chrome download and imports the verified bytes. Profile staging retains prompt/editor/tab identity for resumed transfers. Previously unstaged tasks can recover from an already-open editor that matches their saved scene prompt. Recovery callbacks use the current workflow command lease, and only validated Flow editor paths can be reopened. Content-script version 6 requires refresh rather than adding a listener to an older injection.

Added explicit handling for Flow's supplied minor/unsafe-context block notice. New blocked results stop media waiting, are persisted with status blocked and code FLOW_CONTENT_BLOCKED, and are not resubmitted on resume. A blocked editor is not downloaded during recovery. Existing gallery notices are counted before submission to avoid treating an unchanged older notice as a newly blocked generation. Prompts are not rewritten in response to a safety block. The guide points users to Flow's review/feedback and refund notice. Other completed assets retain their state.

Validation covers changed preview URLs, icon-only editor toolbars, hidden videos, incorrect editor identities, prompts left in the composer, the full Original size click sequence, resumed prompt matching, blocked task reuse and encrypted cloud restoration of blocked status alongside completed media.

Editor matcher validation passed against real DOM browser fixtures with a changed blob URL, multiple hidden video elements, a separate icon-only toolbar, a prompt left in the composer, a mismatched editor path and collapsed prompt history backed by a verified asset path. The full simulated video-save path clicked Download media → Original size and never fetched the preview URL. The standard 69 JavaScript tests and 17 UI tests passed; additional focused recovery/safety cases and the five editor fixtures passed after the final guards. Seven cloud context tests passed, including restoration of blocked task state with completed media preserved. Production build and syntax/whitespace checks passed. The recovered scene_004 clip is marked done at 8.042667 seconds; all four narration chunks remain completed.

## Persistent scene format repair and independent-scene recovery

Added a backend refinement module and authenticated `/v1/refinement/*` actions using existing project access, leases, checkpoints, prompt registry, MongoDB context and R2 snapshot publication. The additive master template is seeded without replacing existing project customizations. Backend-owned history files resist raw PUT replacement. Repair reservations pin the master version before Claude dispatch; operation-specific response files allow recovery without another paid call. History and attempt limits survive cloud restore. Version application and completed-scene regeneration allocate a new attempt while retaining prior media and receipts.

Flow content version 7 classifies newly observed errors, compares notice counts against the pre-submission baseline, and preserves failure codes through the browser worker. Explicit format/length/unsupported-syntax errors qualify for opt-in Claude repair. Safety/content blocks never trigger rewriting or resubmission; generic prompt rejection requires manual review. Credit, network, temporary and unknown failures do not trigger repair. A new Scene Recovery tab exposes settings, original/revised prompts, failure history, queued manual format repair, editable drafts and completed-scene regeneration. Prompt History edits and restores the new master using its existing versioning controls.

Visual generation records unresolved scenes and continues independent sequences when configured. Later clips in a failed connected sequence defer. Every chunk saves its missing coverage; assembly refuses incomplete coverage. Actual submitted prompt hashes and repair versions are recorded alongside planner provenance for both old list and current object clip-plan layouts. Existing settings saves preserve the additive configuration. Fixed null-render checkpoint handling in the scheduler. Existing legacy-backend functionality remains available; the new repair path requires the Python backend capability.

Scope limitation: this implements format-only refinement, rather than automatic safety/content-policy prompt rewrites. There is no new moderation-bypass loop. Provider/account failures retain conservative recovery and do not silently regenerate uncertain work.

Saved-project compatibility was checked on a disposable copy: 272 original files remained byte-identical and 123 completed assets remained readable through FastAPI. A read-only saved-workflow check reused completed assets with zero external generation calls. No live paid Claude or Flow generation was submitted during development.

Validation: 79 JavaScript regression tests passed; 92 backend tests passed with two opt-in live Mongo locking tests skipped. The production TypeScript/Vite build passed. All 20 browser cases were validated; the five FastAPI UI cases were rerun successfully after fixing a test teardown race (the panel now closes before its disposable HTTP server). Scene selector labeling was made explicit for assistive tools. Syntax and diff whitespace checks passed. Live provider generation and live cross-device execution were not exercised; cloud history recovery uses the existing in-memory Mongo/R2 test providers and real encryption/snapshot pipeline.

## Cloud project context viewer

Added a read-only Project Context tab using the existing authenticated cloud storage inspection and file APIs. Sections cover project summary, story/scenes, settings and video length, versioned prompts, workflow checkpoints and task states, asset references, refinement/generation history, and full redacted context. Story/scenes Markdown can be read directly from verified R2 bytes; a JSON export contains the displayed metadata. The UI labels the cloud revision and explains that unsynchronized local changes are not included.

Cloud file reads now accept an optional expected revision, refusing mismatches before transfer. Existing callers remain compatible when no revision is supplied. No database schema, workflow execution or project-file migration changed. The viewer preserves the mounted Studio form and does not trigger generation or synchronization. Backend storage tests verify read-only behavior, redaction and revision mismatch handling; the UI test exercises context navigation, script preview, JSON export and draft preservation.

## Editable cloud workspace and organized media UI

Project Context now embeds the existing immutable prompt editor and a new preference editor. The authenticated settings API accepts a validated partial patch under an optimistic settings fingerprint, checks active local/backend runs, and reuses cloud write leases plus verified sync receipts. Unknown preferences and every task/progress/render record are preserved. Consumed voice, visual-timing and render preferences are locked; the project length remains creation-only. Cloud-required edits refuse unlinked projects. Legacy Studio fields are updated after successful settings saves so a subsequent form save cannot silently restore old values.

The cloud workspace presents summary cards, readable scripts and scene lists, task statuses, versioned prompts, recent activity and advanced JSON separately. A shared on-demand media gallery provides image/video/audio filtering, previews, native playback and downloads for Project Context and both storage views. Object URLs are revoked on replacement/unmount and cloud revision changes. Grouped navigation and consistent visual treatments improve the side-panel layout while the existing Studio controls remain mounted.

Backend tests exercise verified cloud settings publication, stale-write rejection, active-session protection, fixed generation preferences and byte-for-byte media preservation. Browser tests cover settings and prompt edits, retained progress, image/video preview controls, JSON export and draft preservation. No real projects were edited or live generation submitted during implementation.

Validation for the editable workspace: production build/typecheck passed; 79 JavaScript tests, 93 backend tests and all 22 browser tests passed (two opt-in live Mongo locking cases remain skipped). A disposable saved-project check preserved 273 original files and verified 123 completed assets through FastAPI. The narrow-panel media view was visually inspected from a browser screenshot. Existing production data was not edited and no paid generation was submitted.

## Workflow reliability and coordinated Chrome instances

The analysis/implementation plan is in reliability-profile-plan.md. Flow content version 8 preserves stable editor identity before navigation and stores a per-output receipt containing project, output/task base, editor path, opaque asset ID and originating profile. URL query strings/cookies are excluded. Matching can reacquire a changed media element by the saved editor link, and refuses ambiguous equal prompts. The browser adapter can recover an already confirmed output after navigation; visual task recovery retries transfer only, with a bounded count. Unresolved transfers remain inflight/recoverable and are recorded as missing coverage while independent sequences proceed.

Assistant version 14 uses the same canonical visible response root for text and Markdown. Nearest streaming markers prevent a stale outer marker from ending an active stream, hidden historical nodes are ignored, and generic articles are no longer accepted as assistant replies. Conversation identity changes are rejected. Complete response receipt writes retry the same bytes; per-chunk visual response names avoid shared-last-response ambiguity. Confirmed pre-submission/API rejections return the operation to pending without erasing completed work. Existing listener versions require refresh instead of duplicate injection.

Added a SQLite version 4 profile registry with a pre-migration backup and updated migration inventories. Per-instance registration proofs are private and checked against a backend digest; session authorizations and live heartbeats remain memory-only. Sanitized per-project routing/configuration and append-only history use the existing MongoDB/R2 context. The existing scheduler mutex provides stage assignment/claim fencing; unsubmitted stages may move, while uncertain submissions remain pinned. The scheduler splits visual planning into a writer stage only for opt-in coordinated projects. Worker alarms/polling provide dispatch without a parallel WebSocket stack. Profiles busy on another project, offline, disabled, missing required tabs or lacking project access are not eligible.

The Profiles UI exposes registration, names, permitted platforms, priorities, project routing, online/project-access state, current assignments, safe manual reassignment, pause/resume and history. Provider credit/rate/auth/account holds are persisted and block automatic account rotation, including official API mode. Original-profile confirmation is required after resolving a hold. Gemini tab inventory is supported, but no Gemini generation adapter is advertised. Cross-device restore carries routing history, not execution authority or browser credentials; new instances must register and unlock locally.

Also bounded companion request waits, cloud receipt polling, visual completion waits and FFmpeg health probes. Cached single-flight health checks reduce repeated subprocess work, and memoized registration identity avoids competing installation proofs. Test-server teardown now has a hard cleanup bound for disposable fixtures; production server lifecycle is unchanged. No live provider generation was submitted and existing production storage was not modified during this work.

Final validation: 82 JavaScript tests, 100 backend tests and all 28 browser tests passed; two opt-in live Mongo locking tests remain skipped. The final browser run completed in 55 seconds, including panel-close continuation and fresh-story progression. Added a handoff/rate-limit race test confirming that provider holds survive pause/reassignment requests. Build/typecheck, syntax and whitespace checks passed. A disposable compatibility copy retained all 289 source files byte-for-byte and exposed 123 completed assets through FastAPI. Provider interactions use deterministic fixtures/mocks; no live paid generation or real multi-account dispatch was performed. Existing legacy tasks without an unambiguous saved Flow identity can still require review after bounded recovery; they are never guessed or regenerated automatically.
