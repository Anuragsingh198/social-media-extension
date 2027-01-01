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
