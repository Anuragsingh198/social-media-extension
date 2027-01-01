BEGIN IMMEDIATE;
CREATE TABLE workflow_runs (
 project_id TEXT PRIMARY KEY REFERENCES projects(id),
 id TEXT NOT NULL, status TEXT NOT NULL, executor TEXT NOT NULL,
 details TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE workflow_commands (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
 run_id TEXT NOT NULL, status TEXT NOT NULL, details TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX commands_by_run ON workflow_commands(project_id,run_id,status);
PRAGMA user_version=2;
COMMIT;
