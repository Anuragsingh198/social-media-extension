BEGIN IMMEDIATE;
CREATE TABLE browser_profiles (id TEXT PRIMARY KEY, proof TEXT NOT NULL, details TEXT NOT NULL, updated_at TEXT NOT NULL);
PRAGMA user_version=4;
COMMIT;
