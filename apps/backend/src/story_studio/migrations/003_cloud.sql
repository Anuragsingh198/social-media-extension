BEGIN IMMEDIATE;
CREATE TABLE cloud_links (
 project_id TEXT PRIMARY KEY REFERENCES projects(id), cloud_id TEXT NOT NULL,
 endpoint TEXT NOT NULL, account TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
 baseline_hash TEXT, file_cache TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE cloud_outbox (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
 base_revision INTEGER NOT NULL, source_hash TEXT NOT NULL, details TEXT NOT NULL,
 status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL
);
CREATE INDEX cloud_outbox_pending ON cloud_outbox(project_id,status);
CREATE TABLE cloud_jobs (
 id TEXT PRIMARY KEY, details TEXT NOT NULL
);
CREATE TABLE cloud_restores (id TEXT PRIMARY KEY, details TEXT NOT NULL);
CREATE TABLE cloud_lease_requests (project_id TEXT PRIMARY KEY REFERENCES projects(id), request_id TEXT NOT NULL);
PRAGMA user_version=3;
COMMIT;
