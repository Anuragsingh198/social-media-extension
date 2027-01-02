> Update: Google Drive integration has since been removed. Drive-specific descriptions below record the earlier migration. Current cloud storage uses MongoDB/R2; see [cloud sync](cloud-sync.md).

# Python companion compatibility migration

The FastAPI companion implements the existing protocol 4 HTTP API. The React panel, browser automation, file names, project-state.json version 1 and pairing token remain compatible. The subsequent [SQLite migration](sqlite-migration.md) now adds durable metadata while retaining the original files and JSON checkpoint API.

## Start or switch the companion

The Python environment for this checkout has already been installed. For a fresh checkout, use Python 3.11 or newer and run the following from the repository folder.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r apps/backend/requirements.lock.txt
```

Stop or pause the workflow and wait for its checkpoint before changing companion processes. Stop the old companion in its terminal with Ctrl+C, then start Python in that terminal so the same environment settings are available.

```sh
.venv/bin/python companion/server.py
```

The default storage remains youtube-automation/ in this repository. FLOW_STUDIO_HOME and FLOW_STUDIO_PORT retain their meanings. Keep the same storage path and environment variables, including official API credentials and any Drive OAuth/vault configuration. The pairing token is read from the existing config/companion-token and does not need replacing. Unlock protected projects again after the restart because access sessions remain intentionally ephemeral.

The launcher binds 127.0.0.1 before initializing storage and refuses to start when its port is already occupied. Run one companion against a storage directory at a time. Do not use a different port as a way to run two writers on the same projects.

The running Node companion was left untouched during this migration. Validation used temporary ports and directories. Starting Python in the normal port is a separate process switch after the active workflow is stopped.

## Implemented services

| Module | Responsibility |
| --- | --- |
| apps/backend/src/story_studio/api.py | FastAPI protocol-compatible routes, authentication, error envelopes and CORS |
| storage.py | Existing file layout, atomic writes, SHA-256 verification, default initialization without overwrite and resolved-path containment |
| access.py | Existing scrypt password records, sessions, project leases and profile takeover controls |
| media.py | ffprobe, WAV normalization and FFmpeg image/video assembly with matching frame rounding |
| service.py | Render completion, sync coordination, project reservations and legacy-memory isolation |
| drive.py and companion/drive-rpc.js | Private local adapter to the existing encrypted Drive implementation |
| companion/server.py | Local-only launch entry point |

The HTTP API, file operations, passwords/leases, provider requests, audio normalization and FFmpeg assembly run in Python. Google Drive continues to use the existing tested Node module through a private child process over stdin/stdout. This adapter preserves OAuth token encryption, snapshot formats, restore behavior and Drive locks. It does not run the legacy companion HTTP server. Keep Node.js installed when using Drive. Native Python Drive replacement can be addressed separately after live account and cross-runtime fixture validation.

The Python renderer writes to a per-job work directory and publishes final.mp4 after successful output verification. A failed render keeps the previous completed final video intact. Render-job metadata and checkpoint revisions now persist in SQLite. Backend-owned workflow scheduling is now implemented in [the workflow phase](backend-workflows.md). Run/command receipts are durable; subprocesses, unlock keys and active lease credentials remain process-local. Restart recovers runs paused and requires project unlock before explicit resume.

Provider requests retain their environment-variable settings and request bodies. No automatic provider retries were added. A connection timeout after possible submission returns an uncertainty error. The 5,000-character narration limit uses JavaScript UTF-16 length semantics, including emoji.

## Verification and data preservation

The existing companion contract test passes against both the Node and Python implementations. It covers protected projects, binary/file reads and checksums, HEAD requests, rejected access, lease renewal/release, pause/takeover, stale-owner rejection and a short FFmpeg image/video render.

Thirteen additional Python tests cover origin checks, Unicode files, symlink containment, password records in both Node/Python directions, expired leases, mocked provider persistence/timeouts, rate-limit metadata, ElevenLabs voice settings/alignment/length limits, local Drive-adapter startup, audio import/normalization and preservation of a previous final video after render failure. They also verify occupied-port startup leaves storage uninitialized and that subtitles, audio mixing, portrait output and 30 fps timing remain supported.

The browser suite includes a React UI resume through a real FastAPI HTTP process using a synthetic protected project. Other browser checks continue to cover the existing controls and recovery behavior. Live Claude, ElevenLabs, Flow and Google Drive account actions were not submitted.

Ran scripts/verify-python-project-copy.py against a disposable copy of the existing data. All 114 completed assets were readable through FastAPI, all copied state bytes were preserved, and all 228 original files were unchanged. This test does not use actual project passwords or modify the originals. It installs temporary in-memory test sessions only in the copied application.

Useful commands are listed below.

```sh
npm test
npm run test:backend
npm run test:ui
.venv/bin/python scripts/verify-python-project-copy.py
node scripts/verify-existing-projects.js
```

The legacy Node server remains available for rollback. Stop Python before running node companion/server.js with the same storage path and environment. Both implementations read the same project and access-record formats, and both require protected projects to be unlocked after a restart.
