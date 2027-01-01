# SQLite project migration

Phase 4 adds a transactional SQLite catalog at `youtube-automation/config/state.sqlite3`, or `config/state.sqlite3` under FLOW_STUDIO_HOME. Python uses its standard sqlite3 library behind a repository boundary. The extension continues to use protocol 4 and project-state.json version 1.

## Existing projects were imported

The migration imported all three existing projects. The catalog retains 17 completed audio chunks, 97 completed visual entries, the existing final video record, and two uncertain items that were already present. It does not submit generation requests or change those uncertain entries into pending work.

Created a verified full backup at `.local-backups/before-sqlite-20270101T064838176201Z/` before importing. It contains the original data directory, a SHA-256 inventory and a migration report. The backup is private and excluded from Git.

All 228 original files still match their previous checksums. No audio, images, video, scripts, prompts, passwords or access records were moved, rewritten or deleted. The new SQLite database and its runtime/coordination files are additional private metadata outside project folders. SQLite integrity_check returned ok. Repeating the import on the actual data did not create new project revisions.

The Node companion that was already listening on port 8765 was left running. It continues to use the existing JSON files. The updated Python companion uses SQLite when started. Stop the active workflow and previous companion before starting `.venv/bin/python companion/server.py` with the same environment and storage path. Projects need unlocking again after a backend restart.

## What is persistent

| Record | Stored information |
| --- | --- |
| Projects and revisions | Exact checkpoint bytes, hashes, source version, title/status and revision history |
| Migration records | Original checkpoint, importer version, source hash and import report |
| Tasks and attempts | Original task IDs, status, attempt number/base, metadata and asset paths |
| Assets and file inventory | Original relative paths, checksums, byte counts and availability |
| Documents | Versioned script, prompt, scene-plan and timeline contents |
| Chunks, scenes and shots | Indexed narration/continuity metadata from existing machine-readable plans |
| Events | Checkpoint/import/inventory transitions |
| Render jobs | Job IDs, progress, status, completion receipts and interruption errors |
| Pending exports | Checkpoints committed to SQLite but not yet mirrored successfully to JSON |

Media bytes remain in their current folders. Unknown checkpoint fields, original JSON formatting, Hindi/emoji text, attempt suffixes and image displayDuration are retained. Original documents remain available even when an older plan needs manual review before indexing.

Completed tasks whose files are missing are marked blocked in the catalog. Their original legacy status remains done, so the existing UI also stops for recovery rather than silently regenerating. Inflight items are represented as uncertain. Completed renders remain available after restart. A genuinely interrupted render remains recorded for review and is not automatically restarted.

## Checkpoint writes and recovery

The Python repository commits a checkpoint revision, derived task/asset metadata and a pending export in one SQLite transaction. It then atomically writes the exact checkpoint bytes to project-state.json. This preserves the existing extension API and Google Drive snapshot format.

If a process stops after the database commit but before the file write, startup replays that pending export when the file still matches the expected prior version. If the external file has also changed, recovery returns a conflict and retains both versions. It never replaces the external file silently in that case.

When a legacy backend or Drive restore changes a checkpoint without a pending local export, Python imports that checkpoint as a new revision. Existing revisions and attempts remain available. The legacy whole-checkpoint API and its lease coordination remain in use. Moving scheduling and browser ownership into the backend is the next phase, so this migration does not yet make the side panel dispensable during generation.

SQLite uses foreign keys, WAL journaling, FULL synchronization and versioned schema SQL. The first schema is in `apps/backend/src/story_studio/migrations/001_catalog.sql`. A newer schema version is rejected without reinitializing its tables. A local runtime lock prevents two Python companions from owning the same storage directory, including when different ports are selected. Keep the legacy Node and Python writers separate as well.

## Inspection, import and export commands

The default command only scans source files. It does not open SQLite or create a database, lock or SQLite sidecar files.

```sh
.venv/bin/python scripts/migrate-projects.py
```

To import another existing storage directory, first stop its workflow and companion. An explicit apply creates a verified backup outside that directory before committing the import.

```sh
.venv/bin/python scripts/migrate-projects.py --root /path/to/storage --apply
```

The current workspace has already been imported. Applying again is supported, but creates another full backup. A dry-run is sufficient for routine inspection.

Export a database checkpoint and asset manifest to a new, empty directory for recovery. The media files remain at the paths listed in the manifest.

```sh
.venv/bin/python scripts/migrate-projects.py --export-project PROJECT_ID --output /path/to/empty-export
```

Export reads the database using a correctly encoded read-only URI. SQLite may use normal WAL coordination files while reading an active database. Database backups use SQLite's backup API rather than copying a database file while ignoring its WAL.

The authenticated `GET /v1/catalog/{project_id}` endpoint reports the catalog revision and current task states. It enforces the same project session authorization as file access. Direct HTTP access to config and symlink aliases of protected database files is rejected.

## Rollback and validation

For a backend rollback, stop Python before running the retained Node companion against the same storage root. JSON mirrors include successfully saved work, so the legacy engine can continue to reuse the same assets. Keep the SQLite database for revision recovery and subsequent reconciliation.

For a pre-migration restore, use the backup's data directory as a separate FLOW_STUDIO_HOME. Keep the current directory and database until any newer work has been reconciled. Restoring an older snapshot over the active directory could discard newer progress, so the migration tools do not perform that overwrite.

The verification suite passes 46 existing tests, both backend contracts, 28 Python tests and nine browser tests. SQLite coverage includes repeat imports, preserving unknown fields and timings, missing assets, transaction rollback, interrupted export recovery, conflicts, safe read-only CLI inspection, independent database backup, legacy render IDs, restart persistence, schema rejection and runtime ownership. Browser tests include resuming a protected completed project through the real FastAPI HTTP server.

The full existing data was also tested on a disposable copy through the SQLite-enabled FastAPI API. All 114 completed assets were readable, and original checkpoint bytes were preserved. Live provider/Drive account actions were not submitted during migration tests.
