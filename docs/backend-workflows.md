> Update: Google Drive integration has since been removed. Drive-specific descriptions below record the earlier migration. Current cloud storage uses MongoDB/R2; see [cloud sync](cloud-sync.md).

# Backend-owned workflow execution

Phase 5 moves run scheduling, run state, command receipts, lease renewal, official provider jobs and rendering into FastAPI. The React panel is a controller and observer. Browser interaction still runs in the extension's service worker and the existing content scripts. No new application or project format is introduced.

## Activate this phase

1. Stop the current workflow and wait for its checkpoint and lock release.
2. Stop the existing companion in its terminal. From this repository start `.venv/bin/python companion/server.py`, retaining the same `FLOW_STUDIO_HOME` and environment settings. Keep that process running. Do not run two companions against the same storage directory.
3. Reload the existing unpacked extension in place at `chrome://extensions`. Refresh the Claude, ElevenLabs and Flow tabs to load the updated content-script protocol.
4. Connect with the existing pairing token, select the saved project and unlock it. Click **Run / resume project**. The activity log should say **Backend workflow started. You can close this panel.**

The existing companion process was not stopped or restarted by implementation or testing. If the legacy Node server is still running, the extension retains its compatible panel-owned fallback. Backend-owned execution becomes available when the updated Python companion reports `backendWorkflows: true`.

Chrome 120 or newer is required for the half-minute recovery alarm. Active runs use short dispatch polling and 15-second executor heartbeats. Idle dispatch falls back to the alarm; it does not keep an idle worker alive with continuous API calls. Chrome may terminate workers, and alarms can be delayed by sleep or browser scheduling. This implementation persists authority and receipts in the backend rather than relying on worker globals. See [Chrome service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle) and [Chrome alarms](https://developer.chrome.com/docs/extensions/reference/api/alarms).

## Use and profile switching

- Closing or reopening the panel does not cancel execution. Reopening it reconnects to saved progress, logs, previews and controls.
- Keep the companion running and the active Chrome profile and required service tabs open for browser generation. Closing Chrome, sleeping the computer or losing the executor can pause browser work; these actions do not make browser automation headless or transfer account logins.
- **Pause** finishes an accepted operation, then pauses at the next boundary. **Stop** interrupts browser waits and prevents further submissions, saves the current checkpoint and releases execution ownership. Same-profile stop wakes the worker immediately; another profile's request is observed by the heartbeat, normally within 15 seconds.
- An already accepted official API request is allowed to save its result before releasing the lease. The UI can remain `stopping` while this completes. Rendering also finishes before lock release. This preserves results that may already have been billed.
- To move profiles, pair the other profile to the same running companion, select and unlock the same project, then choose **Continue from another profile → Switch to this profile and resume**. The backend asks the former executor to stop, saves its checkpoint and issues a new fenced lease. Service logins remain specific to each profile.
- If the former executor disappears, the backend pauses it after 90 seconds without a heartbeat. A claimed command is retained as uncertain. The existing takeover flow can force a handoff after confirmation if the former profile is unresponsive. Force release cannot cancel an already accepted provider generation.
- Resuming starts from saved story/scene plans and completed media, with the existing recovery guards. It does not infer success from a timeout or automatically repeat an uncertain paid generation. Existing recovery/import/reset controls remain available.
- Backend restart requires pairing/unlocking again and explicit **Run / resume project**. Runs recover paused and claimed commands recover uncertain. Saved files and checkpoint revisions remain available. Drive locks after a process crash may require the existing abandoned-lock recovery after confirming all other devices stopped.

## Execution boundary

The backend builds a durable queue: story, scene plan, one command per audio chunk, timeline, visuals for each chunk, assembly preparation, then native FFmpeg rendering. Chunk and scene counts remain dynamic. Each visual command checkpoints individual assets and preserves narration coverage, alignment, continuity, frame rounding and the ten-second video-window limit. Images retain their narration-based display durations. The worker uses the extracted `workflow-core.js`; the legacy panel recovery tools call the same code.

A command is committed as claimed before it is delivered. Claiming again never replays that command. A lost command response therefore pauses for recovery. Completion receipts are idempotent. On an explicit resume, a new queue reconciles the original checkpoints and media files before any submission. A new profile receives a different lease; old writes, callbacks and completions are rejected. Content callbacks carry command IDs, without receiving project passwords, leases, API keys or pairing tokens.

Long Claude/ElevenLabs browser tasks acknowledge acceptance immediately and return results through separate runtime receipts. Optional official API requests run as native backend jobs; the worker polls small receipts instead of holding a long fetch open. Provider submissions use an idempotency key. A lost HTTP response can retry that same submission receipt without repeating generation. Existing explicit rate-limit retries remain supported. API credentials stay in the companion environment.

## Storage and compatibility

`migrations/002_workflows.sql` adds `workflow_runs` and `workflow_commands` to the existing SQLite catalog. Before upgrading, SQLite creates a consistent `config/state.before-workflows.sqlite3` snapshot if one does not already exist. The migration is additive and transactional. It runs when the updated Python companion opens its database.

The original project-state.json version 1, Markdown files, prompt templates, attempt IDs, media paths, audio/visual completion entries, final.mp4, password records, pairing token and IndexedDB staging store remain compatible. Media stays in the same folders. Per-chunk `assets/visual-result_<chunk>.json` records are added during execution to preserve assembly segments and previous-shot context across worker commands. Existing media is reused.

The durable run/command tables contain schedule metadata, receipts and progress. Unlock-session keys and active lease credentials stay in backend memory. A running backend renews its owned lease and session independently of the panel. The extension only stores its profile executor ID and the existing session-scoped credentials.

The legacy Node companion remains available for rollback. Stop execution and the Python process before switching back. Node reads the existing mirrored checkpoint and original media; it does not use backend run tables. Backend-owned scheduling requires Python.

## Verification

- `npm test`: 49 extension/domain/compatibility tests, including worker execution without a DOM, staged recovery and asynchronous browser receipts.
- `npm run test:backend`: shared contracts against Node and Python plus 41 Python tests. It covers restart, disconnection, duplicate claims/receipts, separate-profile handoff, stale callbacks/writes, stop checkpoints, native render completion, session renewal, provider idempotency and preservation of accepted speech output during stop.
- `npm run test:ui`: ten production-React browser checks. Two use real FastAPI and SQLite with a separate browser execution context hosting the actual worker module. One closes the panel during execution and waits for backend completion. Chrome API boundaries are simulated; these are not a live account or full Chrome profile lifecycle test.
- `node scripts/verify-saved-workflow.cjs`: runs the completed real project's eleven chunks and 97 assembly segments through the shared dispatched stages with all prospective writes kept in memory and all external generation forbidden. It reuses 108 completed assets. It also reuses the other project's six completed audio assets without executing its interrupted chunk.
- `node scripts/verify-existing-projects.js --baseline .local-backups/before-phase-0-20270101T054640Z/inventory.json`: all 228 original files are byte-identical; the two original uncertain entries remain unchanged.
- `.venv/bin/python scripts/verify-python-project-copy.py`: a disposable copy preserves original checkpoint bytes and exposes all 114 completed assets through FastAPI, including the additive schema upgrade.

No live Claude, ElevenLabs, Flow or Drive generations were submitted. Live account automation, browser process termination during provider generation and multi-device Drive switching still need a controlled live validation. Cloud database/object-storage migration remains a later phase.
