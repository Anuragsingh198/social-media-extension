BEGIN IMMEDIATE;
CREATE TABLE projects (
 id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0,
 checkpoint BLOB, checkpoint_hash TEXT, manifest_hash TEXT,
 title TEXT, status TEXT, source_version INTEGER, updated_at TEXT NOT NULL
);
CREATE TABLE revisions (
 project_id TEXT NOT NULL REFERENCES projects(id), revision INTEGER NOT NULL,
 checkpoint BLOB NOT NULL, checkpoint_hash TEXT NOT NULL, source TEXT NOT NULL,
 created_at TEXT NOT NULL, PRIMARY KEY(project_id,revision)
);
CREATE TABLE migrations (
 project_id TEXT NOT NULL REFERENCES projects(id), importer_version INTEGER NOT NULL,
 source_hash TEXT NOT NULL, original_checkpoint BLOB NOT NULL, report TEXT NOT NULL,
 created_at TEXT NOT NULL, PRIMARY KEY(project_id,importer_version,source_hash)
);
CREATE TABLE files (
 project_id TEXT NOT NULL REFERENCES projects(id), path TEXT NOT NULL,
 sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, mtime_ns INTEGER NOT NULL,
 PRIMARY KEY(project_id,path)
);
CREATE TABLE assets (
 project_id TEXT NOT NULL REFERENCES projects(id), path TEXT NOT NULL,
 kind TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
 availability TEXT NOT NULL, PRIMARY KEY(project_id,path)
);
CREATE TABLE tasks (
 project_id TEXT NOT NULL REFERENCES projects(id), kind TEXT NOT NULL, id TEXT NOT NULL,
 state TEXT NOT NULL, legacy_status TEXT, attempt INTEGER NOT NULL,
 asset_path TEXT, details TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(project_id,kind,id)
);
CREATE TABLE task_attempts (
 project_id TEXT NOT NULL REFERENCES projects(id), kind TEXT NOT NULL, task_id TEXT NOT NULL,
 attempt INTEGER NOT NULL, base TEXT, state TEXT NOT NULL, details TEXT NOT NULL,
 PRIMARY KEY(project_id,kind,task_id,attempt)
);
CREATE TABLE documents (
 project_id TEXT NOT NULL REFERENCES projects(id), path TEXT NOT NULL,
 sha256 TEXT NOT NULL, content BLOB NOT NULL, PRIMARY KEY(project_id,path,sha256)
);
CREATE TABLE chunks (
 project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL,
 ordinal INTEGER NOT NULL, details TEXT NOT NULL, PRIMARY KEY(project_id,id)
);
CREATE TABLE scenes (
 project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL,
 chunk_id TEXT NOT NULL, ordinal INTEGER NOT NULL, details TEXT NOT NULL,
 PRIMARY KEY(project_id,id)
);
CREATE TABLE shots (
 project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL,
 scene_id TEXT NOT NULL, ordinal INTEGER NOT NULL, details TEXT NOT NULL,
 PRIMARY KEY(project_id,id)
);
CREATE TABLE events (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT,
 project_id TEXT NOT NULL REFERENCES projects(id), revision INTEGER,
 kind TEXT NOT NULL, details TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE pending_exports (
 project_id TEXT PRIMARY KEY REFERENCES projects(id), previous_hash TEXT,
 target_hash TEXT NOT NULL, checkpoint BLOB NOT NULL
);
CREATE TABLE render_jobs (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
 status TEXT NOT NULL, details TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX tasks_by_status ON tasks(project_id,active,state);
CREATE INDEX events_by_project ON events(project_id,sequence);
CREATE INDEX jobs_by_status ON render_jobs(project_id,status);
PRAGMA user_version=1;
COMMIT;
