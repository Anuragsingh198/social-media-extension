# Reliability and profile coordination implementation

Analysis: content.js retains an editor path only after a full-text selected-editor match. Flow can replace the media node during asynchronous gallery/editor rendering; exact source URL matches then find nothing. Browser visual dispatch has no independent deadline. assistant.js uses a primary root for text but a separate broader root for Markdown; old streaming flags can keep a completed story waiting. Existing task receipts and leases are reusable, but executors have no profile registry and each entire run is tied to one executor.

Incremental plan:
1. Persist stable Flow editor/media identity before attempting a download, locate exact matching gallery links across DOM updates, bound download recovery, defer unresolved transfers without resubmitting generation.
2. Use one canonical assistant-response root, scope streaming/completion checks, validate stable response candidates, persist response receipts, add bounded watchdogs and recovery logs.
3. Register profile instances with private installation proofs, configured platform permissions, current tab availability and heartbeat freshness in SQLite. Publish sanitized per-project routing/configuration/assignment history through the existing encrypted MongoDB/R2 context.
4. Opt in per project to stage-boundary routing. Split visual planning from Flow execution, select eligible authorized instances atomically, keep submitted work pinned, preserve quota/auth/service holds instead of account rotation. Reuse bounded polling and alarms rather than adding a second transport.
5. Add profile UI, platform preferences, stage selection, status/history and controlled manual reassignment. Browser APIs access only their own profile; no credentials/cookies are shared. Gemini tab presence can be reported, but an unimplemented automation adapter must never be advertised as executable.
6. Test identity ambiguity, changed DOM/media URLs, completed/streaming writer responses, stale/disconnected instances, atomic dispatch, holds, interrupted tasks, cloud history restore and existing project compatibility. No live paid generation is required.
