> Implementation update: Phase 6 uses MongoDB Atlas and Cloudflare R2 at the user's request, with direct-device coordination and an optional hosted FastAPI coordinator. The original Supabase recommendation below is historical. See [cloud sync](cloud-sync.md).

# Story Studio migration proposal

Status — approved. Phase 0 and Phase 1 implementation is recorded in [implementation progress](implementation-progress.md). This document preserves the architecture and staged plan that was reviewed before application changes began.

## 1. Scope and evidence

The target is the existing Manifest V3 Chrome extension. React, TypeScript, Vite, Tailwind CSS and a Python FastAPI companion will replace implementation layers incrementally. Browser automation, local files, existing projects, Google Drive backups and optional official APIs remain supported.

Reviewed the manifest, panel, all 11 top-level JavaScript modules, three companion modules, two default prompts, README and ten test files. Inspected project metadata, file inventories and sizes without reading credentials or changing stored data. The repository currently has no package.json, dependency lockfile, Python package, build pipeline, database migrations or CI configuration. There are no applicable AGENTS.md files in this repository inventory.

Executed `node --test tests/*.test.js`. All 29 existing tests passed. FFmpeg and ffprobe are installed on this host. The suite includes a conditional short render integration case. Real Claude, ElevenLabs, Google Drive, Flow and multiple-device sessions were not exercised during this analysis.

The saved data includes three projects. One completed project has 11 completed audio chunks and 98 visual entries, of which 97 are done and one remains inflight. Its files occupy approximately 366 MiB. Another project has six completed audio chunks and one inflight chunk. Project status alone is therefore insufficient to determine task completion.

## 2. Current architecture

```mermaid
flowchart TD
  Panel[panel.html and studio-ui.js] --> Pipeline[pipeline.js workflow and UI state]
  Pipeline --> Client[companion-client.js]
  Pipeline --> Browser[assistant.js and content.js in service tabs]
  Browser --> Worker[background.js Chrome APIs]
  Worker --> Client
  Worker --> Recovery[IndexedDB visual recovery]
  Client --> Node[Node HTTP companion]
  Node --> Disk[Local project files]
  Node --> FFmpeg[FFmpeg and ffprobe]
  Node --> Drive[Optional encrypted Google Drive snapshots]
  Node --> APIs[Optional Claude and ElevenLabs APIs]
```

| Component | Current responsibility | Treatment |
| --- | --- | --- |
| manifest.json | MV3 permissions, service worker, side panel | Keep MV3 and current capabilities, introduce generated build output |
| panel.html | Story Studio controls, styles, video player | Replace markup incrementally with React components |
| studio-ui.js | Logging, tab selection, script injection, Flow completion messages | Extract typed browser adapter and UI state subscriptions |
| pipeline.js, 1,240 lines | Project forms, workflow, storage, timing, recovery, previews, handoff, Drive UI | Split by responsibility before changing execution ownership |
| assistant.js, 570 lines | Claude text capture, Markdown extraction, ElevenLabs editor checks, version markers and downloads | Preserve site behavior and move into separate typed adapters |
| content.js, 360 lines | Flow image/video selection, prompt entry, generation wait, visual capture, stop | Preserve and isolate as Flow content entry |
| background.js | Debugger input, downloads, saves, staging recovery, lease alarm | Retain as extension worker, separate message handlers |
| companion-client.js | Authenticated loopback HTTP, protocol 4, sessions, leases, checksum verification | Preserve v1 compatibility and replace global API with typed client |
| visual-plan.js | Plan validation, narration matching, audio alignment, image/video windows, continuity prompts | Reuse as framework-independent TypeScript domain code |
| studio-timing.js | Markdown narration, subtitle parsing/writing, timing helpers | Reuse active helpers and identify uncalled helpers before removal |
| json-repair.js | Model JSON repair followed by validation | Reuse with fixtures and explicit strict validation |
| download-matching.js | Matches attributable or unambiguous audio downloads | Reuse with current ambiguity behavior |
| visual-recovery-store.js | IndexedDB staging for visuals before upload | Retain database name and keys for recovery compatibility |
| companion/server.js, 527 lines | HTTP API, file I/O, rendering, official APIs, Drive coordination | Move behind compatible FastAPI routes in stages |
| companion/project-access.js | Password verifier, sessions, local leases | Preserve existing verifier and unlock behavior using standard library interoperability tests |
| companion/drive-store.js, 300 lines | OAuth, encrypted snapshots, restore, conflict handling and remote locks | Preserve format and existing backups through a provider adapter |
| tests/ | Unit and companion integration tests | Retain and extend around actual failure and migration boundaries |

There are no external Node packages today. Runtime dependencies are Node.js, Chrome APIs, local filesystem, FFmpeg/ffprobe and the selected remote services. Development after migration adds managed JavaScript and Python dependency lockfiles.

The current HTTP surface is grouped below. FastAPI compatibility tests must cover the actual methods, response bodies, status codes and authentication headers before the Node companion is retired.

| Current route group | Behavior to preserve |
| --- | --- |
| GET /v1/health and /v1/projects | Dependency/API availability and local project discovery |
| GET /v1/list and GET/HEAD/PUT /v1/file/... | Authenticated inventories, file reads, existence checks and checksum-confirmed writes |
| POST /v1/access/{status,create,protect,unlock,lock} | Legacy and protected-project access |
| POST /v1/access/{lease,renew,keepalive,release,monitor,takeover,pause} | Exclusive execution and handoff control |
| POST /v1/drive/{status,authorize,restore,recover-lock,link,sync} | Existing Google Drive operations and encrypted format |
| POST /v1/import-download, /v1/normalize-audio and /v1/probe | Import from Downloads, WAV normalization and media inspection |
| POST /v1/claude and /v1/tts | Optional official requests and durable response artifacts |
| POST /v1/render and GET /v1/jobs/{id} | Render submission, progress and completion receipts |

Current requests use X-Flow-Token, X-Project-Session and X-Project-Lease. The response protocol header is X-Flow-Studio-Protocol with value 4. The new API will preserve these through a compatibility layer while new command/event endpoints use negotiated capabilities.

The supported UI contains Story Studio only. The removed standalone Flow Queue must stay removed. ChatGPT host permissions and helper branches still exist, but the active writer path in pipeline.js selects Claude. Do not advertise a selectable ChatGPT workflow without implementing and testing one separately.

## 3. Existing workflow and compatibility requirements

1. Pair a profile with the companion, create or unlock a project, select settings and optionally edit master prompts.
2. Claude returns story Markdown. The extension normalizes it and saves story.md. Claude does not need to create a downloadable attachment.
3. A second Claude request creates a dynamic chunk/scene plan, validated against the full story. scenes.md contains readable sections plus its flow-scenes-json machine block. Narration chunks have a 5,000-character limit.
4. Generate audio chunks sequentially using the ElevenLabs page or optional API. Save response/version evidence before generation or recovery. Normalize audio to 48 kHz stereo WAV and measure duration.
5. Compute scene times from character alignment when available, otherwise use proportional estimates. Produce subtitles and measured timeline artifacts.
6. Claude plans visuals per audio chunk with verbatim narration partitions, character/style context and continuity. Image, video and mixed modes are supported. New visuals use windows of at most ten seconds. Older completed stills retain their previous duration.
7. Flow generates one visual at a time. The worker temporarily stages bytes in IndexedDB and uploads to the companion. Existing completed files are reused. Uncertain submissions require recovery or explicit retry.
8. FFmpeg assembles at 30 fps, holds images, combines video coverage with narration, applies supported subtitles and optional audio assets, and writes output/final.mp4. The extension offers on-demand playback and download.
9. Pause/stop save checkpoints. Same-device profile handoff coordinates a lease release. Drive-linked runs optionally refresh and publish encrypted snapshots for another device.

Preserve prompt customization, Hindi/Unicode narration, speaker/editor verification, audio version selection, manual image/audio imports, character profiles, uploaded reference images, attempt suffixes, settings locks, subtitle fallback and final-video playback. Uploaded reference images are stored today, but there is no implemented Flow attachment pipeline that guarantees visual identity from those files.

## 4. Findings and technical debt

| Priority | Finding and evidence | Proposed action |
| --- | --- | --- |
| High | ensureAudio inflight recovery includes Flow-specific folder/kind/id variables that are not defined in that function | Add an isolated regression case, repair audio recovery, restore staged-visual recovery to the correct path |
| High | recoverStagedAsset is handled by background.js, but the pipeline call is misplaced in ensureAudio and absent from ensureVisual | Recover staged visual bytes before considering a new generation |
| High | Workflow state is held by the side panel, including currentState, control and completion callbacks | Backend owns durable tasks, extension worker owns browser dispatch, panel becomes an observer/controller |
| High | Companion job maps, leases, dirty-sync sets and unlocked sessions are in memory | Persist jobs, task receipts, lease versions and sync outbox. Keep secret unlock material intentionally ephemeral |
| High | Version 1 project JSON, receipts and asset files are updated separately | Introduce transactions and recovery reconciliation across files and metadata |
| High | Cross-device lock state uses Drive files, while offline mode cannot guarantee a sole writer | Central transactional cloud leases with monotonic fencing for cloud runs, explicit offline branches |
| High | Browser submissions have no transactional external acknowledgment | Persist intent, submission evidence and receipts. Represent uncertainty and prohibit automatic billed retries |
| Medium | Final playback loads the entire MP4 blob into extension memory. Uploads also use whole buffers and base64 messages | Add authenticated streaming/range playback and resumable transfers with checksums |
| Medium | Completed-project metadata can contain an inflight visual alongside a valid final output | Import each task independently and reconcile evidence without clearing the completed render |
| Medium | Checkpoints rewrite accumulated logs and entire state. UI status has no durable event cursor | Append events, paginate logs and resume event subscriptions from a cursor |
| Medium | Protocol 4 and loopback address are hardcoded in several locations | Central configuration and explicit protocol capability negotiation |
| Medium | Old image import replaces the entry without preserving all fields such as displayDuration | Normalize task metadata and preserve validated fields during recovery |
| Medium | Title and settings forms, retry actions and async loading share globals | Typed stores, request ownership, query cancellation and error boundaries |
| Medium | JSON repair is permissive, tests extract functions by source slicing and some tests assert source strings | Runtime schemas and behavior-level contract tests with representative fixtures |
| Medium | Current prompt generation combines long character JSON and generic previous-shot context | Structured continuity fields, prompt versions and context scoped to relevant characters |
| Medium | File path checks are lexical. Different routes apply different sender/project validation | Central path containment including symlinks, typed message validation, sender authorization and scoped capabilities |

The interrupted-audio error was reproduced in an isolated VM using a stubbed Chrome runtime and an inflight audio record. It fails with `ReferenceError: folder is not defined` before saved audio discovery. This defect remains unchanged pending implementation approval.

## 5. Proposed architecture and responsibility boundaries

React renders state and sends commands. It does not directly mutate workflow files. A typed extension worker dispatches browser tasks to the existing site adapters, records task acknowledgments and reconnects after suspension. A local FastAPI companion owns the database, files, render subprocesses and durable task scheduling.

For cloud-enabled projects, a second deployment mode of the same FastAPI package provides account authorization, transactional lease coordination and signed object-transfer operations. It holds privileged cloud credentials. Each device still runs a local companion for browser automation, file access and FFmpeg. The cloud coordinator is a service dependency with its own hosting cost/availability, not a substitute for the local agent.

```mermaid
flowchart TD
  UI[React side panel] --> Local[Local FastAPI command and event API]
  Worker[Chrome service worker] <--> Local
  Worker <--> Sites[Claude, ElevenLabs and Flow adapters]
  Local --> SQLite[SQLite tasks, events and sync outbox]
  Local --> Files[Existing local project assets]
  Local --> Render[Durable render worker and FFmpeg]
  Local <--> Cloud[FastAPI cloud coordinator]
  Cloud --> Postgres[Supabase PostgreSQL and Auth]
  Cloud --> R2[Private Cloudflare R2 objects]
  Local <--> Drive[Existing encrypted Drive backup adapter]
```

Use small application services such as ProjectService, WorkflowService, RecoveryService, RenderService and SyncService. Inject repository, asset-store, identity, clock and browser-dispatch interfaces. Database adapters must provide real transactions and conditional updates. Avoid a generic storage interface that hides the distinction between object bytes, queryable state and snapshot backups.

Keep one canonical timing implementation in TypeScript initially. The worker runs the reused deterministic planning functions and submits validated plans to FastAPI. Port timing to Python only if needed later, with cross-language fixture parity. Do not maintain two independently changing versions of the same algorithm.

Run render and synchronization work through persisted job rows and a worker process. FastAPI request background callbacks alone will not provide crash recovery. Chrome service workers can be terminated, so no authoritative task state should depend on a worker global. [Chrome lifecycle documentation](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle), [FastAPI background work guidance](https://fastapi.tiangolo.com/tutorial/background-tasks/).

Proposed stack includes React, TypeScript, Vite, Tailwind CSS, TanStack Query for requests/cache, a small workflow reducer, Pydantic, SQLAlchemy, Alembic, SQLite locally, PostgreSQL remotely, httpx, boto3 and the existing FFmpeg CLI. Reuse standard Python cryptographic libraries for the existing backup format. Lock supported versions after a toolchain compatibility check. Keep Node temporarily for the old companion and JavaScript tests during the transition.

Vite must emit packaged side-panel, worker and content-script entry points. Bundle Tailwind locally using its Vite integration. Use stable content-script output names while legacy injection paths remain active, no remote runtime JavaScript and no development-server dependency in released builds. [Vite production builds](https://vite.dev/guide/build.html), [Tailwind Vite installation](https://tailwindcss.com/docs/installation/using-vite), [Chrome extension content security policy](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy).

## 6. Proposed repository structure

```text
story-studio/
  apps/
    extension/
      package.json
      vite.config.ts
      tsconfig.json
      manifest.config.ts
      sidepanel.html
      src/
        ui/
          app/{App.tsx,providers.tsx}
          components/{Button,Dialog,Progress,TaskBadge,MediaPlayer}/
          features/{projects,workflow,timeline,assets,prompts,recovery,settings}/
          hooks/
          styles/theme.css
        background/{index.ts,router.ts,browser-dispatch.ts,downloads.ts,input.ts}
        content/{claude.ts,elevenlabs.ts,flow.ts}
        adapters/{chrome,companion,recovery}/
        config/
    backend/
      pyproject.toml
      uv.lock
      src/story_studio/
        main.py
        config.py
        api/{dependencies.py,errors.py,local,cloud,compat_v1}/
        domain/{projects.py,tasks.py,assets.py,leases.py,events.py}
        services/{projects.py,workflow.py,recovery.py,render.py,sync.py}
        automation/{commands.py,receipts.py,dispatcher.py}
        ports/{repositories.py,asset_store.py,backup_store.py,identity.py}
        infrastructure/
          database/{models,sqlite,postgres,unit_of_work.py}/
          storage/{local.py,r2.py,supabase.py,drive.py}
          integrations/{anthropic.py,elevenlabs.py}
          credentials/{legacy_access.py,vault.py}
          rendering/{ffmpeg.py,process.py}
        workers/{render.py,sync.py,reconcile.py}
        migrations/{legacy_import.py,legacy_export.py}
      alembic/
      tests/{unit,contracts,integration,migration}/
  packages/
    domain/src/{plans,timing,narration,json,continuity}/
    contracts/{json-schema,generated-ts,fixtures}/
  tests/{browser,compatibility,fixtures}/
  scripts/{build,dev,doctor,backup,migrate}/
  docs/{architecture,migration,operations,decisions}/
  legacy/                       # temporary compatibility code during rollout
  dist/extension/               # unpacked production build
  youtube-automation/           # existing ignored runtime directory retained
  package.json
  package-lock.json
  .github/workflows/ci.yml
```

The tree describes module responsibilities. Create folders as a phase needs them rather than generating empty layers. Preserve runtime location through FLOW_STUDIO_HOME, including installations outside this repository. Retain a stable unpacked extension path or verify extension identity before changing it, because an ID change affects IndexedDB and Chrome storage access.

## 7. Cloud provider evaluation

Provider allowances were checked against official pages during this review. Recheck at account setup because limits and eligibility change.

| Provider | Free allowance and bandwidth | Fit and limitations |
| --- | --- | --- |
| Supabase PostgreSQL and Auth | 500 MB database, 50,000 monthly active users, 5 GB uncached and 5 GB cached egress, two active free projects. Free projects pause after one week of inactivity | Recommended metadata store and account identity. PostgreSQL transactions and membership policies suit tasks and leases. Local operation must tolerate a paused cloud project |
| Neon PostgreSQL | Current documentation lists 1 GB per project, 100 CU-hours per project/month and 5 GB public transfer per project. Compute scales to zero after five minutes | Portable PostgreSQL alternative. Account identity and object storage still need a deliberate integration. Quota exhaustion can suspend service |
| Cloudflare R2 Standard | 10 GB-month storage, one million Class A operations and ten million Class B operations monthly, with no R2 Internet egress charge | Recommended binary asset storage. S3-compatible transfer adapter, private buckets, multipart upload and expiring signed URLs. Storage and operation overages can be billed |
| Supabase Storage | 1 GB file storage on Free, with the Supabase egress quotas and a maximum global upload limit of 50 MB on Free | Simpler single-provider alternative for small assets. The 50 MB per-file ceiling is unsuitable for many finished videos and long narration files |
| Existing Google Drive | Uses the connected account's available storage | Preserve as an optional encrypted backup/restore provider. Existing snapshot locking and conflict handling should remain compatible. It is not a replacement for transactional task metadata |

Sources are [Supabase pricing](https://supabase.com/pricing), [Neon plans](https://neon.com/docs/introduction/plans), [R2 pricing](https://developers.cloudflare.com/r2/pricing/) and [Supabase upload limits](https://supabase.com/docs/guides/storage/uploads/file-limits).

Recommend Supabase for metadata and identity, R2 for media and scripts, and SQLite plus local files as durable device storage. The observed 366 MiB project illustrates why video bytes should stay outside PostgreSQL. Free allowances support an initial deployment but do not guarantee production availability, unlimited media or zero costs. Database backups, retention, quotas and availability require explicit operational settings. Hosted FastAPI execution and third-party generation are separate costs.

Use provider interfaces with adapters for LocalAssetStore, R2AssetStore and optional SupabaseAssetStore. Drive implements a separate BackupStore contract because it manages encrypted snapshots. Credentials for R2 and privileged database access stay on the coordinator. Devices receive narrowly scoped transfer permissions. R2 supports S3 presigned URLs. [R2 signed transfer documentation](https://developers.cloudflare.com/r2/api/s3/presigned-urls/).

## 8. Proposed persistent schema

Use UUIDs for new internal records and preserve existing project/task IDs as legacy identifiers. All child records carry project_id with foreign keys that prevent cross-project links. PostgreSQL uses timestamptz, bigint revision counters and JSONB for settings and versioned provider evidence. SQLite stores equivalent JSON with application validation and integer UTC timestamps. Durations use integer microseconds and rational frame rates to avoid cumulative rounding differences.

| Table | Principal fields and constraints |
| --- | --- |
| users | id, identity_provider, identity_subject, created_at. Unique provider/subject |
| projects | id, legacy_id, owner_id, title, state, settings, schema_version, revision, created_at, updated_at |
| project_members | project_id, user_id, role. Composite primary key, owner/editor/viewer policy |
| devices | id, user_id, display_name, last_seen_at, revoked_at |
| project_documents | id, project_id, kind, version, asset_id, content_hash. Versioned story, scenes and prompts |
| chunks | id, project_id, legacy_id, ordinal, narration_document_id, text_start, text_end, measured_duration_us. Unique project/legacy_id and project/ordinal |
| scenes | id, project_id, chunk_id, legacy_id, ordinal, narration range, sequence_id, description, continuity, start_us, end_us |
| shots | id, project_id, scene_id, legacy_id, ordinal, media_type, prompt_version, narration range, start_us, end_us, continuity |
| tasks | id, project_id, legacy_id, stage, target_id, state, input_hash, current_attempt, revision, created_at, updated_at |
| task_attempts | id, project_id, task_id, attempt_number, dispatch_id, submission_state, provider_receipt, started_at, ended_at, error. Unique task/attempt and dispatch ID |
| task_dependencies | project_id, task_id, depends_on_task_id. Unique edge, validated acyclic graph |
| assets | id, project_id, task_attempt_id, kind, content_hash, bytes, mime, duration_us, availability, encryption_version, created_at |
| asset_locations | id, project_id, asset_id, provider, device_id, object_key or local_relative_path, transfer_state, verified_at. No signed URLs persisted |
| workflow_runs | id, project_id, device_id, state, requested_control, started_at, ended_at, lease_epoch |
| project_leases | project_id primary key, run_id, owner_device_id, epoch, expires_at. Atomic conditional renewal and acquisition |
| events | project_id, sequence, event_id, task_id, run_id, kind, redacted_payload, created_at. Unique project/sequence and event_id |
| render_jobs | id, project_id, task_id, manifest_asset_id, state, progress, heartbeat_at, output_asset_id, receipt, error |
| migrations | project_id, importer_version, source_manifest_hash, state, report, committed_at. Unique project/importer/source hash |
| sync_outbox, sync_cursors | Device-local pending operations, operation ID, base revision, retry deadline, acknowledged revision and last received event cursor |

Store narration, prompts and provider responses as versioned documents/assets. The database can reference text offsets into documents, keeping large content outside frequent queries. Public cloud metadata should contain only necessary task and sharing fields. Keep sensitive document payloads encrypted when uploading through the backup-compatible asset path.

Required indexes include tasks(project_id,state), scenes(chunk_id,ordinal), shots(scene_id,ordinal), events(project_id,sequence), render_jobs(state,heartbeat_at), and assets(project_id,content_hash). Deduplicate within a project, with references that preserve different task attempts. A matching content hash alone never proves that the asset belongs to a particular task.

Cloud project membership is enforced at the API and database boundary. Supabase row-level security must be tested with ordinary user credentials, and privileged operations must independently check membership because privileged credentials can bypass policies. [Supabase row-level security documentation](https://supabase.com/docs/guides/database/postgres/row-level-security).

## 9. Task lifecycle, sync and recovery

The proposed task lifecycle is pending → ready → dispatching → submitted → collecting → completed. Failed, blocked, interrupted and uncertain are separate states. Pause and stop are durable run commands. A disconnected browser marks browser work as waiting for a device, while backend rendering can continue.

Before browser submission, commit the attempt and dispatch ID. After clicking, record submission evidence. Commit asset registration and task completion together only after bytes are durably stored and checked. If a process dies between a site click and receipt persistence, reconcile against the site/version marker or saved file. Do not infer failure and repeat a potentially charged action.

Local scheduling uses SQLite transactions. Online project ownership uses a PostgreSQL lease transaction with server time and increasing epochs. Every accepted result carries its epoch. A stale owner may save bytes as recoverable output but cannot advance the active workflow. Handoff requests stop, waits for committed task evidence, releases ownership and lets the next profile/device reconcile before running.

Use a transactional outbox for metadata changes and asset uploads. Upload to a temporary or immutable object key, verify byte count and digest, then commit a ready asset reference. Recover orphaned uploads separately. Download required inputs before enabling a resumed task. Local completion and cloud synchronization have distinct statuses, so pending upload never triggers regeneration.

If cloud coordination is unavailable, retain editing and recovery locally. New billed tasks for cloud-managed projects require ownership or an explicitly chosen offline branch. Reconnection detects conflicting revisions and presents both branches. Never merge completed/uncertain task state using last-write-wins.

Events stream from local FastAPI using authenticated fetch streaming and durable cursors, with bounded polling fallback. Browser dispatch can use worker polling and alarms so a dropped connection does not lose commands. Lease renewal must come from the actual browser executor, not merely from a living HTTP process. Persist command acknowledgments and browser-tab/task association.

Limit retries to safe reads, resumable byte transfers and clearly rejected submissions, with backoff, jitter and Retry-After handling. Provider timeouts after submission become uncertain. An idempotency key deduplicates our commands, but cannot supply exactly-once guarantees for third-party browser buttons.

## 10. Existing data migration and rollback

1. Inventory the configured FLOW_STUDIO_HOME and produce a dry-run report. Read state files and manifests, count assets and compute a source inventory checksum. Exclude credentials from logs and exports.
2. Pause writers for the project and acquire the legacy lease during the final import. Copy a consistent backup including its access records through a protected local migration path. Never upload local pairing tokens, OAuth tokens or environment files.
3. Import into a new SQLite database transaction. Preserve project IDs, chunk/scene/shot IDs, attempt suffixes, timestamps, settings defaults and paths. Existing media remains in place.
4. Import story.md and scenes.md without rewriting them. Preserve unknown fields and the complete original state as a local versioned source artifact. Preserve all prompt versions, alignments, clip plans, receipts and manual recovery files.
5. Map operations, audio, video, visualPlans and render to tasks and attempts. Completed entries are reconciled against file existence, size and probe results. Inflight entries become uncertain unless durable evidence establishes completion. Missing completed files become blocked, never silently pending.
6. Import staged IndexedDB assets through the same extension origin. Keep the flow-studio-media database and key structure until staging is drained. A different Chrome profile cannot read another profile's IndexedDB, so cross-profile handoff must first save staged bytes to the companion or require recovery from the original profile.
7. Preserve the existing scrypt parameters, verifier representation, Drive key derivation context and encrypted snapshot format. Test Python/Node interoperability using synthetic fixtures. Unlocked sessions expire and users unlock again after a companion restart.
8. Record an import manifest and committed migration version. Re-running import against an unchanged source must not duplicate rows or generation attempts. Do not run the old and new writers concurrently against a migrated project.
9. Keep legacy JSON export available from the new repository through a versioned exporter. Switch a project to the new authority only after validation. Rollback restores the original consistent snapshot. Post-migration work requires a verified export before returning to the old engine, otherwise it stays in the new database for recovery.
10. Cloud onboarding is separate from local import. An authenticated user explicitly claims an unlocked local project, creates membership, uploads verified assets and receives a synchronization report. A project password alone does not become a global account credential. Legacy projects without passwords remain available locally and must be claimed before cloud sharing.

For the completed sample, the acceptance report must preserve 11 completed audio records, 97 completed visual records, the remaining uncertain visual record and the valid final video. Reconciliation may resolve the uncertain record when evidence supports it. It must never queue regeneration simply because that record exists.

Keep existing encrypted Drive backups readable. For R2, carry forward encrypted project content using established library primitives and versioned envelopes, with decrypting preview served by the local agent. Metadata exposure is limited but not zero, including identifiers, sizes and workflow state. Password/key handling needs explicit interoperability tests before enabling cloud writes. Account recovery and project-password recovery remain separate.

## 11. Proposed UI

The side panel opens to Projects and the most recent project. A compact project header shows status, active profile/device, saved checkpoint and sync state. The main project view uses Overview, Timeline, Assets and Settings navigation, with a persistent run/pause/stop control area.

Reusable components include ProjectCard, StageProgress, TaskBadge, TaskList, ErrorNotice, RecoveryDialog, MediaPlayer, PromptEditor and ConnectionStatus. Apply consistent Tailwind design tokens for spacing, type, surfaces, focus and status colors. Support narrow panels and wide extension tabs without creating a separate product.

Display completed/total tasks per stage and the current task. Do not invent an overall percentage while Claude is still determining scene counts. Distinguish generation, saving, synchronization, rendering and waiting for user action. Preserve exact narration and continuity fields in the timeline, with lazy media loading, virtualization and a warning when timestamps are estimated.

Retry opens the relevant task context with its previous attempts and saved outputs. Recovery should offer verified reuse/import before regeneration. Pause and stop acknowledge the durable command, then show when the checkpoint is committed. Finished video uses streaming seek, fullscreen controls and export. Toasts report transient changes while persistent failures remain in the task view.

## 12. Incremental implementation and acceptance gates

| Phase | Work | Required evidence before the next phase |
| --- | --- | --- |
| 0. Baseline and recovery coverage | Record protocol/message contracts, add redacted fixtures, reproduce and fix misplaced recovery code | Existing tests pass plus interrupted-audio and staged-visual recovery tests, with no generation request on recovery |
| 1. Modular extraction | Separate UI bindings, domain functions and browser adapters in the existing JS implementation | Same workflow inputs produce equivalent plans, IDs, receipts and files. Existing extension still runs |
| 2. React build and UI parity | Add React/TS/Vite/Tailwind, typed contracts and packaged MV3 entries. Move forms, controls, previews and logs into components | Built extension loads with CSP intact. Creation/unlock, prompts, manual recovery, handoff and video preview match current behavior. Browser smoke tests pass |
| 3. FastAPI compatibility service | Port file/access/official API/render routes with v1 contract adapter, preserve storage root and Drive formats | Run a shared protocol suite against Node and Python. Verify passwords, unauthorized writes, file checksums, Unicode and render parity |
| 4. SQLite and migration | Add repositories, schema migrations, dry-run importer/exporter and durable jobs. Initially retain existing scheduling behind adapters | Repeated import is idempotent. Validate completed and interrupted project copies, crash recovery and rollback export |
| 5. Durable workflow ownership | Move task state and scheduling to FastAPI, worker dispatch and receipt reconciliation, event stream | Close/reopen panel, suspend worker, restart companion, lose connection after submission, hand off profiles. Completed assets are reused and uncertain work is not auto-resubmitted |
| 6. Cloud database and storage | Add Supabase identity/metadata, R2 private transfers, cloud coordinator, quotas and outbox. Keep Drive adapter | Two accounts cannot access each other's projects. Two devices cannot advance the same run. Test upload interruption, expired URLs, offline divergence and checksum mismatch |
| 7. UI refinement and operational readiness | Streaming playback, responsive navigation, accessibility, paginated logs, diagnostics, packaging and CI | Extension browser tests, migration restore drill, realistic media stress test, dependency checks and documented release/rollback procedure |

Each phase delivers a working extension and a reviewable diff. Do not remove the temporary Node or legacy compatibility layer until the Python implementation and data migrations meet their parity gates. Use one backend owner per storage root during cutover. A major change to protocol semantics gets a new negotiated protocol version rather than silently claiming protocol 4.

## 13. Risks and operational decisions

| Risk | Mitigation |
| --- | --- |
| Third-party DOM changes or generation restrictions | Versioned site adapters, fixtures, explicit site errors and manual recovery |
| False assumption that a closed panel or suspended worker means generation failed | Durable attempts and receipt reconciliation, no uncertain automatic resubmission |
| Changing extension ID loses access to staged bytes | Preserve install identity, drain staging and test upgrade from the current unpacked installation |
| Python changes Unicode indexing, float rounding or subprocess behavior | Shared Hindi/emoji fixtures, explicit UTF-16 versus code-point conversion and frame-boundary parity |
| Legacy encrypted backups become unreadable | Synthetic cross-runtime fixtures and unchanged format until a separately versioned migration |
| Cloud quota or inactivity pause blocks sync | Durable local outbox, visible sync state, quota thresholds and restore runbook |
| Cloud and local lease disagreement | Central online epochs and explicit offline branches, never two authoritative writers |
| Upload completed but metadata commit failed | Immutable keys, finalize receipts and orphan reconciliation |
| Partial render or restart appears complete | Temporary outputs, persistent render manifests and verified final rename/receipt |
| Hosted credentials accidentally ship through Vite | Separate server configuration, build inspection and no privileged keys under frontend environment variables |
| Existing project password is confused with cloud identity | Separate account authentication, membership and local project unlock |
| Free-tier service is treated as production SLA | Availability objectives and paid scaling thresholds remain explicit operational choices |

## 14. Approval request

Approve this phased migration with Supabase PostgreSQL/Auth, Cloudflare R2, a local FastAPI companion, a small cloud FastAPI coordinator, and a React/TypeScript extension UI. Local files and SQLite remain durable when cloud services are unavailable. Existing Drive backups and project-password unlock remain supported.

Approval starts Phase 0 recovery coverage and Phase 1 modular extraction. Provider provisioning, cloud upload and deployment happen in Phase 6 after local compatibility gates pass. Hosting selection and account credentials are resolved before that deployment. Consult implementation progress for completed work and verification results.
