# MongoDB and Cloudflare R2: continue on another device

Phase 6 follows the updated provider choice: MongoDB Atlas stores cloud project metadata, revision receipts and device leases; private Cloudflare R2 stores encrypted project files. SQLite and the original media directories remain on each device. The earlier Supabase recommendation is superseded for this implementation.

## Current verification

The supplied `.env` credentials pass real MongoDB and R2 connection checks. A generated synthetic project was uploaded, restored on a separate temporary device directory, checked for exact media bytes, completed/uncertain task states and attempt IDs, then removed from MongoDB and R2. Existing projects were not uploaded by implementation or testing.

The existing companion process was left running. Its capability response still reports no cloud support, so restart that process once to activate this code. Existing file/metadata migrations are additive and apply at the updated companion's next startup.

All 228 original stored files remain byte-identical. The existing 17 completed audio chunks, 97 visuals, final video and two uncertain records remain available. A disposable-copy test exposes all 114 completed assets through the updated FastAPI API. A read-only workflow simulation reuses the completed project's eleven chunks and 97 segments without generation or original-file writes.

## Direct mode: recommended for your trusted devices

A separately hosted coordinator is not required. Each device runs the normal local companion and uses the same MongoDB database, private R2 bucket and workspace name. The companion hosts the cloud coordination API internally; it does not expose a new public port. MongoDB performs atomic revision and lease updates across devices.

1. Keep `.env` private on each device. Use `.env.example` as the field reference. The current `.env` is excluded from Git and Docker build contexts and has owner-only permissions.
2. Set these variables on each trusted device:

```dotenv
FLOW_CLOUD_MODE=direct
FLOW_CLOUD_WORKSPACE=personal
MONGODB_URI=
MONGODB_DATABASE=story_studio
CLOUDFLARE_R2_ACCOUNT_ID=
CLOUDFLARE_R2_ACCESS_KEY_ID=
CLOUDFLARE_R2_SECRET_ACCESS_KEY=
CLOUDFLARE_R2_BUCKET=story-studio-private
FLOW_CLOUD_PROJECT_QUOTA_BYTES=4294967296
```

Use the values you configured, including the actual bucket name. MongoDB usernames/passwords containing reserved URI characters should be URL-encoded. The driver adapter also handles an otherwise rejected userinfo section using standard URI quoting without rewriting `.env`. Keep the same MongoDB host/database, R2 account/bucket and workspace on participating devices. Device-local storage directories may differ. Credential rotation does not intentionally change cloud project identities.

3. Install Python 3.11+, Node.js 20+ and FFmpeg on each device. Node supplies the existing encryption bridge, for cloud backups. Install the cloud dependencies and verify configuration from the repository folder:

```sh
.venv/bin/python -m pip install -r apps/backend/requirements-cloud.lock.txt
.venv/bin/python scripts/check-cloud-config.py
.venv/bin/python scripts/check-cloud-config.py --connect
```

The checker prints missing variable names and connection status, never credential values. `--connect` opens the metadata collection/index and checks the bucket; it uploads no project files. MongoDB Atlas must allow the device's public IP, and its database user needs access to the chosen database. The R2 key needs read/write access limited to the chosen private bucket. Keep public bucket access disabled.

4. Stop the current workflow and wait for its checkpoint. Restart the companion in the same terminal/environment:

```sh
.venv/bin/python companion/server.py
```

The launcher reads `.env`; existing exported environment values take precedence. Keep `FLOW_STUDIO_HOME` pointing to the same directory used before the update, or leave it blank for this repository's `youtube-automation/`. Do not run two companions against that directory. Reload the existing unpacked extension in place and refresh the provider tabs.

5. Unlock a saved project. Open **Continue on another device → Cloud backup and restore**, then click **Back up selected project to cloud**. Wait for verified completion. This is the explicit action that uploads that project's files. It does not move or delete the local files. Projects without a password must first use the existing password-protection control.
6. On the other device, install the extension and companion, configure its `.env`, and sign in to the provider websites there. Click **List cloud projects**, choose the project, enter its original project password, then **Restore to this device**. All files are verified before publishing the restored directory. The original completion flags, attempt identities, prompts, scripts, alignment, scene plans and media paths are retained.
7. Click **Run / resume project**. Completed audio/images/videos are reused by the existing guards; uncertain submissions stay blocked until their existing recovery evidence is available. Browser sessions, pairing tokens and provider logins are specific to each device and are not copied.

When moving back to a device that already has the project, stop/sync the other device, then use **Refresh selected local project from cloud**. Refresh requires that the local copy still matches its last synced baseline. It creates a local backup before replacing files. Conflicting local edits are preserved and cause a conflict response; there is no last-write-wins merge. This phase does not supply a conflict-merging editor or an arbitrary branch-fork UI.

## Execution and failure behavior

Cloud-managed projects require cloud ownership before paid browser/API submissions. A device obtains a server-timed lease with an increasing epoch and renews it during execution. The acquisition request ID is durable, so a lost response can retry the same request without leaving an unexplained competing lock. Another device cannot advance the same revision while ownership is valid. Renewals, object publication and snapshot commits check the lease/epoch. The MongoDB lease expires after two minutes without renewal.

Before a worker can continue past a checkpoint, the local API returns a cloud transfer job receipt and the client polls for verified publication. This keeps long R2 transfers out of a single long Chrome fetch while preserving the checkpoint-before-submission barrier. A lost cloud connection stops further workflow advancement and retains local files and outbox entries. Already submitted external requests remain uncertain until their saved evidence can be reconciled. A storage quota or failed upload never resets completed media to pending.

At the end of execution, the panel shows cloud synchronization as active until publication and lease release finish. It can display a local finished video even if cloud sync needs attention; that error must be resolved before expecting the other device to have the newest result. Manual sync retries the durable queue. Do not close the companion during an active transfer. A browser panel can close while native transfer jobs continue; after reopening, check cloud status and the project list.

Local projects that were never linked keep their existing offline behavior. A cloud-linked project can still be read and reviewed locally while cloud access is unavailable, but new generation and cloud-controlled writes are blocked until ownership can be confirmed. No automatic offline branch is created.

Google Drive integration has been removed. MongoDB/R2 supplies cloud checkpoint authority. Existing Drive backup data and local credentials are retained without being read or used by the application.

## Data handling

- Project files remain in their original local directories. Media is not stored in MongoDB.
- R2 files and the file manifest use authenticated encryption through the existing Node backup primitives and the existing password-derived project key. Standard library encryption is reused; the Drive backup format and derivation code are unchanged. An independent cloud domain binds encrypted blocks to their cloud project, relative file and part index.
- The project password verifier/access record is inside the encrypted manifest. MongoDB stores the derivation salt, project identity/title, revisions, opaque encrypted object references and lease metadata. Cloud account access alone does not decrypt the project.
- Pairing tokens, environment files, OAuth credentials, provider API keys and SQLite databases are not project snapshot inputs. Staged content and transfer receipts contain no raw project keys or passwords.
- Files are split into at most 8 MiB plaintext blocks. Uploads verify ciphertext size and SHA-256 by reading it back before publication. Restore checks ciphertext, authenticated decryption, per-file size/hash and the presence of completed assets/final video.
- Only after all referenced objects are ready does an atomic MongoDB compare-and-swap advance the snapshot revision. Idempotent operation IDs reconcile lost commit responses. A local SQLite outbox and encrypted staging retain interrupted uploads.
- Existing local refresh targets are protected by an inventory baseline and retained backup. A SQLite restore journal recovers a crash between directory moves. Originals are retained when validation fails.
- The additive local schema migration creates `config/state.before-cloud.sqlite3` before adding cloud links, outbox, jobs, restore journals and lease requests. Version 1 project JSON and existing passwords/media stay compatible.
- Cloud objects are not automatically garbage-collected. The database retains the latest 100 compact snapshot descriptors; encrypted objects from prior versions remain within the configured project budget. Garbage collection and a historical snapshot browser are future work.

Direct mode is for trusted personal devices: each has database and bucket credentials. The workspace label organizes projects; it is not a security boundary between holders of the same database credentials. Use the hosted option below when credentials must be centralized, and provision separate workspace tokens for separate access scopes.

## Optional hosted coordinator

Deploy `companion/cloud_server.py` with MongoDB/R2 credentials and a random `FLOW_CLOUD_SERVER_TOKEN` of at least 32 characters behind HTTPS. `apps/backend/Dockerfile.cloud` is a deployment artifact; `.dockerignore` excludes project data, credentials, backups and local environments. The coordinator has no local project-directory access and does not need the device's project passwords or Node codec.

Configure devices with `FLOW_CLOUD_MODE=hosted`, `FLOW_CLOUD_URL=https://your-coordinator-origin` and `FLOW_CLOUD_TOKEN` matching the server token. In this mode only the coordinator holds MongoDB/R2 credentials. The coordinator performs an authenticated streaming proxy for bounded encrypted blocks rather than issuing public or persisted signed URLs. It verifies bytes before snapshot publication. Hosting bandwidth/CPU and service availability are separate considerations.

The provided environment-token authentication supports a personal workspace. There is no public sign-up, password-reset, invitation or billing UI in this phase. The coordinator's injected account mapping is covered by workspace-isolation tests; production multi-account provisioning should use an established account identity system in a subsequent phase.

## Limits and provider references

MongoDB's Atlas Free cluster has connection, operation and data-transfer limits, so media stays in R2. Free clusters have a maximum of 500 connections and a rolling seven-day allowance of 10 GB in and 10 GB out. Check your selected tier and backup policies in the [Atlas Free cluster limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/).

R2 Standard includes 10 GB-month storage, one million Class A operations and ten million Class B operations per month, with free R2 Internet egress. Its other storage classes and overages have different charges. The per-project application limit includes retained encrypted blobs and defaults to 4 GiB; it does not enforce an entire account's free allowance or prevent all provider charges. See [R2 pricing](https://developers.cloudflare.com/r2/pricing/).

The database adapter uses atomic conditional updates and server time, with majority writes; see [MongoDB update operations](https://www.mongodb.com/docs/languages/python/pymongo-driver/current/crud/update/). The R2 adapter uses the supported boto3 S3 endpoint; see [Cloudflare's boto3 guide](https://developers.cloudflare.com/r2/examples/aws/boto3/).

## Verification commands

```sh
npm test
npm run test:backend
npm run test:ui
.venv/bin/python scripts/verify-python-project-copy.py
node scripts/verify-saved-workflow.cjs
node scripts/verify-existing-projects.js --baseline .local-backups/before-phase-0-20270101T054640Z/inventory.json
```

Cloud contract tests cover encrypted two-device restore, account isolation, wrong passwords, upload interruption/restart, quota failures, corruption, conflicting revisions, unchanged refresh with backup, restore-journal recovery, HTTP checkpoint jobs, lost publication/acquisition responses and workflow fencing. The extension suite passes 52 tests, the backend suite passes 59 with real MongoDB tests enabled, and the browser suite passes eleven checks. Separate opt-in tests use `STORY_TEST_MONGODB_URI` against a disposable MongoDB instance; they create/drop uniquely named test databases only. They passed against a real isolated MongoDB 8 container during implementation.

`scripts/verify-live-cloud.py` is an explicit live-provider test. It creates a tiny synthetic project under temporary local directories, verifies real backup/restore, and deletes only that generated project's R2 objects and MongoDB document. It never reads or uploads the real `youtube-automation/` projects. Live verification has passed with the configured account. No live Claude, ElevenLabs or Flow generation was submitted.
