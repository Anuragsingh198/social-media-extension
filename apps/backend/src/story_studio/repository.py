"""Transactional metadata with a byte-preserving legacy checkpoint mirror."""
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone

from .storage import ServiceError, atomic, valid_id

IMPORTER_VERSION = 1
SCHEMA_VERSION = 4
DATABASE_FILES = frozenset({"config/state.sqlite3", "config/state.sqlite3-wal", "config/state.sqlite3-shm", "config/python-runtime.lock", "config/state.before-workflows.sqlite3", "config/state.before-cloud.sqlite3", "config/state.before-profiles.sqlite3"})


def digest(data):
    return hashlib.sha256(data).hexdigest()


def stamp():
    return datetime.now(timezone.utc).isoformat()


def compact(value):
    return json.dumps(value, ensure_ascii=True, separators=(",", ":"))


class SqliteRepository:
    def __init__(self, files):
        self.files = files
        self.path = files.contained(["config", "state.sqlite3"])
        self.connection = None
        self.lock = threading.RLock()

    def open(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(self.path, isolation_level=None, check_same_thread=False, timeout=10)
        os.chmod(self.path, 0o600)
        self.connection.row_factory = sqlite3.Row
        self.connection.execute("PRAGMA foreign_keys=ON")
        self.connection.execute("PRAGMA busy_timeout=10000")
        version = self.connection.execute("PRAGMA user_version").fetchone()[0]
        if version > SCHEMA_VERSION:
            self.close()
            raise ServiceError("The database schema is newer than this companion. Use the matching backend.", 409)
        self.connection.execute("PRAGMA journal_mode=WAL")
        self.connection.execute("PRAGMA synchronous=FULL")
        if version == 0:
            self.connection.executescript((Path(__file__).parent / "migrations/001_catalog.sql").read_text())
        if version < 2:
            # A consistent SQLite snapshot precedes the additive scheduler migration.
            backup_path = self.path.with_name("state.before-workflows.sqlite3")
            if not backup_path.exists():
                with sqlite3.connect(backup_path) as backup:
                    self.connection.backup(backup)
                os.chmod(backup_path, 0o600)
            self.connection.executescript((Path(__file__).parent / "migrations/002_workflows.sql").read_text())
        if version < 3:
            backup_path = self.path.with_name("state.before-cloud.sqlite3")
            if not backup_path.exists():
                with sqlite3.connect(backup_path) as backup:
                    self.connection.backup(backup)
                os.chmod(backup_path, 0o600)
            self.connection.executescript((Path(__file__).parent / "migrations/003_cloud.sql").read_text())
        if version < 4:
            backup_path=self.path.with_name('state.before-profiles.sqlite3')
            if not backup_path.exists():
                with sqlite3.connect(backup_path) as backup:self.connection.backup(backup)
                os.chmod(backup_path,0o600)
            self.connection.executescript((Path(__file__).parent/'migrations/004_profiles.sql').read_text())
        return self

    def close(self):
        if self.connection:
            self.connection.close()
            self.connection = None

    @contextmanager
    def transaction(self):
        with self.lock:
            self.connection.execute("BEGIN IMMEDIATE")
            try:
                yield
                self.connection.execute("COMMIT")
            except BaseException:
                self.connection.execute("ROLLBACK")
                raise

    def row(self, project):
        return self.connection.execute("SELECT * FROM projects WHERE id=?", (project,)).fetchone()

    def ensure_project(self, project):
        if not valid_id(project):
            raise ServiceError("Invalid project ID.")
        self.connection.execute("INSERT OR IGNORE INTO projects(id,updated_at) VALUES (?,?)", (project, stamp()))

    def scan(self, project, checkpoint=None):
        if not valid_id(project):
            raise ServiceError("Invalid project ID.")
        directory = self.files.contained(["projects", project])
        raw = checkpoint if checkpoint is not None else (directory / "project-state.json").read_bytes()
        try:
            state = json.loads(raw)
        except (ValueError, UnicodeError):
            raise ServiceError("Invalid project checkpoint for "+project+". Original files were retained.")
        if not isinstance(state, dict) or state.get("id") != project:
            raise ServiceError("Project state does not match its directory: "+project)
        if state.get("version", 1) != 1:
            raise ServiceError("Unsupported project schema for "+project+". Original files were retained.", 409)
        for key in ("audio", "video", "operations", "visualPlans", "attempts"):
            if key in state and not isinstance(state[key], dict):
                raise ServiceError("Invalid "+key+" in "+project+". Original files were retained.")
        cache = {}
        if self.connection:
            cache = {row["path"]: row for row in self.connection.execute("SELECT * FROM files WHERE project_id=?", (project,))}
        entries, documents = [], {}
        if directory.exists():
            for current, directories, names in os.walk(directory, followlinks=False):
                directories[:] = sorted(name for name in directories if not name.startswith("work-") and not (Path(current)/name).is_symlink())
                for name in sorted(names):
                    file = Path(current)/name
                    if file.is_symlink() or not file.is_file() or name.endswith(".tmp"):
                        continue
                    relative = file.relative_to(directory).as_posix()
                    stat = file.stat()
                    old = cache.get(relative)
                    is_document = (relative.endswith(".md") or relative.startswith("prompts/") or
                        re.fullmatch(r"assets/(?:visual-plan_[^/]+|clip-plan_[^/]+|timeline|visual-timeline|assembly|render-receipt|character-profile)\.json", relative))
                    content = raw if relative == "project-state.json" else file.read_bytes() if is_document else None
                    sha = digest(content) if content is not None else old["sha256"] if old and old["bytes"] == stat.st_size and old["mtime_ns"] == stat.st_mtime_ns else self.hash_file(file)
                    if file.stat().st_mtime_ns != stat.st_mtime_ns or file.stat().st_size != stat.st_size:
                        raise ServiceError("Project files changed during import. Retry after the current operation finishes.", 409)
                    entries.append({"path": relative, "sha256": sha, "bytes": len(content) if relative == "project-state.json" else stat.st_size, "mtime_ns": stat.st_mtime_ns})
                    if is_document:
                        documents[relative] = content
        if not any(entry["path"] == "project-state.json" for entry in entries):
            entries.append({"path": "project-state.json", "sha256": digest(raw), "bytes": len(raw), "mtime_ns": 0})
        manifest = digest(compact(sorted((e["path"], e["sha256"]) for e in entries)).encode())
        return {"id": project, "state": state, "raw": raw, "hash": digest(raw), "manifest": manifest, "files": entries, "documents": documents}

    @staticmethod
    def hash_file(file):
        with file.open("rb") as handle:
            return hashlib.file_digest(handle, "sha256").hexdigest()

    def task_rows(self, snapshot):
        state, project = snapshot["state"], snapshot["id"]
        files = {entry["path"]: entry for entry in snapshot["files"]}
        tasks = []
        def add(kind, item, value):
            entry = value if isinstance(value, dict) else {"status": value}
            status, asset = entry.get("status", "pending"), entry.get("file")
            if asset:
                self.files.safe_file("projects/"+project+"/"+asset)
            normalized = "completed" if status == "done" or kind == "render" and status == "complete" else "uncertain" if status == "inflight" else status
            if status == "done" and kind in ("audio", "visual") and (asset not in files or files[asset]["bytes"] <= 0):
                normalized = "blocked"
            required = {"story": "story.md", "scenes": "scenes.md"}.get(item) if kind == "operation" else None
            if status == "done" and required and required not in files:
                normalized = "blocked"
            if kind == "render" and status == "complete" and not files.get("output/final.mp4", {}).get("bytes"):
                normalized = "blocked"
            attempt = state.get("attempts", {}).get(item, 1)
            if not isinstance(attempt, int) or attempt < 1:
                attempt = 1
            tasks.append({"project": project, "kind": kind, "id": item, "state": normalized, "legacy_status": status,
                "attempt": attempt, "asset_path": asset, "base": entry.get("base", item if attempt == 1 else item+"_r"+str(attempt)), "details": compact(entry)})
        for kind, key in (("audio", "audio"), ("visual", "video"), ("operation", "operations"), ("visual-plan", "visualPlans")):
            for item, value in state.get(key, {}).items():
                add(kind, item, value)
        if isinstance(state.get("render"), dict):
            add("render", "render", state["render"])
        return tasks

    def report(self, snapshot):
        tasks = self.task_rows(snapshot)
        return {"id": snapshot["id"], "source_hash": snapshot["hash"], "source_version": snapshot["state"].get("version"),
            "completed_audio": sum(t["kind"] == "audio" and t["state"] == "completed" for t in tasks),
            "completed_visuals": sum(t["kind"] == "visual" and t["state"] == "completed" for t in tasks),
            "uncertain": [t["id"] for t in tasks if t["state"] == "uncertain"],
            "blocked": [t["id"] for t in tasks if t["state"] == "blocked"], "files": len(snapshot["files"])}

    def _apply(self, snapshot, source):
        project, state = snapshot["id"], snapshot["state"]
        self.ensure_project(project)
        previous = self.row(project)
        if previous["checkpoint_hash"] == snapshot["hash"] and previous["manifest_hash"] == snapshot["manifest"]:
            return False
        revision = previous["revision"]+1
        self.connection.execute("UPDATE projects SET revision=?,checkpoint=?,checkpoint_hash=?,manifest_hash=?,title=?,status=?,source_version=?,updated_at=? WHERE id=?",
            (revision, snapshot["raw"], snapshot["hash"], snapshot["manifest"], state.get("title"), state.get("status"), state.get("version"), stamp(), project))
        self.connection.execute("INSERT INTO revisions VALUES (?,?,?,?,?,?)", (project, revision, snapshot["raw"], snapshot["hash"], source, stamp()))
        self.connection.execute("INSERT OR IGNORE INTO migrations VALUES (?,?,?,?,?,?)", (project, IMPORTER_VERSION, snapshot["hash"], snapshot["raw"], compact(self.report(snapshot)), stamp()))
        self.connection.execute("DELETE FROM files WHERE project_id=?", (project,))
        self.connection.executemany("INSERT INTO files VALUES (?,?,?,?,?)", [(project, e["path"], e["sha256"], e["bytes"], e["mtime_ns"]) for e in snapshot["files"]])
        self.connection.execute("UPDATE assets SET availability='missing' WHERE project_id=?", (project,))
        for entry in snapshot["files"]:
            folder = entry["path"].split("/")[0]
            kind = {"audio": "audio", "images": "image", "videos": "video", "output": "output"}.get(folder)
            if kind:
                self.connection.execute("INSERT INTO assets VALUES (?,?,?,?,?,?) ON CONFLICT(project_id,path) DO UPDATE SET sha256=excluded.sha256,bytes=excluded.bytes,availability=excluded.availability",
                    (project, entry["path"], kind, entry["sha256"], entry["bytes"], "present" if entry["bytes"] else "empty"))
        self.connection.execute("UPDATE tasks SET active=0 WHERE project_id=?", (project,))
        for task in self.task_rows(snapshot):
            self.connection.execute("INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,1) ON CONFLICT(project_id,kind,id) DO UPDATE SET state=excluded.state,legacy_status=excluded.legacy_status,attempt=excluded.attempt,asset_path=excluded.asset_path,details=excluded.details,active=1",
                (project, task["kind"], task["id"], task["state"], task["legacy_status"], task["attempt"], task["asset_path"], task["details"]))
            self.connection.execute("INSERT INTO task_attempts VALUES (?,?,?,?,?,?,?) ON CONFLICT(project_id,kind,task_id,attempt) DO UPDATE SET base=excluded.base,state=excluded.state,details=excluded.details",
                (project, task["kind"], task["id"], task["attempt"], task["base"], task["state"], task["details"]))
        for path, content in snapshot["documents"].items():
            self.connection.execute("INSERT OR IGNORE INTO documents VALUES (?,?,?,?)", (project, path, digest(content), content))
        self._index_plan(snapshot)
        render = state.get("render")
        if isinstance(render, dict) and isinstance(render.get("job"), str):
            saved_job = self.connection.execute("SELECT status FROM render_jobs WHERE id=?", (render["job"],)).fetchone()
            if not saved_job:
                try:
                    receipt = json.loads(snapshot["documents"].get("assets/render-receipt.json", b"{}"))
                except ValueError:
                    receipt = {}
                output_present = any(e["path"] == "output/final.mp4" and e["bytes"] > 0 for e in snapshot["files"])
                completed = output_present and (render.get("status") == "complete" or receipt.get("job") == render["job"])
                job = {"id": render["job"], "project": project, "status": "complete" if completed else "failed", "progress": 100 if completed else 0}
                if completed:
                    job["result"] = receipt.get("result", {"output": "output/final.mp4"})
                else:
                    job["error"] = "Legacy render completion is uncertain. Review saved output before resetting render."
                self.connection.execute("INSERT INTO render_jobs VALUES (?,?,?,?,?)", (job["id"], project, job["status"], compact(job), stamp()))
        self.connection.execute("INSERT INTO events(project_id,revision,kind,details,created_at) VALUES (?,?,?,?,?)",
            (project, revision, source, compact({"checkpoint_hash": snapshot["hash"]}), stamp()))
        return True

    def _index_plan(self, snapshot):
        project = snapshot["id"]
        raw = snapshot["documents"].get("scenes.md", b"").decode("utf-8", errors="replace")
        match = re.search(r"```flow-scenes-json\s*([\s\S]*?)```", raw)
        try:
            plan = json.loads(match[1]) if match else {}
            for ordinal, chunk in enumerate(plan.get("chunks", [])):
                self.connection.execute("INSERT INTO chunks VALUES (?,?,?,?) ON CONFLICT(project_id,id) DO UPDATE SET ordinal=excluded.ordinal,details=excluded.details", (project, chunk["id"], ordinal, compact(chunk)))
                for index, scene in enumerate(chunk.get("scenes", [])):
                    self.connection.execute("INSERT INTO scenes VALUES (?,?,?,?,?) ON CONFLICT(project_id,id) DO UPDATE SET chunk_id=excluded.chunk_id,ordinal=excluded.ordinal,details=excluded.details", (project, scene["id"], chunk["id"], index, compact(scene)))
            for path, content in snapshot["documents"].items():
                if not path.startswith("assets/visual-plan_"):
                    continue
                for scene in json.loads(content).get("scenes", []):
                    for index, shot in enumerate(scene.get("shots", [])):
                        shot_id = scene["id"]+"_shot_"+str(index+1).zfill(3)
                        self.connection.execute("INSERT INTO shots VALUES (?,?,?,?,?) ON CONFLICT(project_id,id) DO UPDATE SET ordinal=excluded.ordinal,details=excluded.details", (project, shot_id, scene["id"], index, compact(shot)))
        except (ValueError, KeyError, TypeError, AttributeError):
            # The exact original document remains available even if older metadata cannot be indexed.
            self.connection.execute("INSERT INTO events(project_id,kind,details,created_at) VALUES (?,?,?,?)", (project, "legacy-plan-needs-review", "{}", stamp()))

    def import_all(self):
        snapshots = [self.scan(file.parent.name) for file in sorted((self.files.root / "projects").glob("*/project-state.json")) if not file.parent.is_symlink()]
        with self.transaction():
            for snapshot in snapshots:
                if digest(self.files.safe_file("projects/"+snapshot["id"]+"/project-state.json").read_bytes()) != snapshot["hash"]:
                    raise ServiceError("A project changed during import. Retry after its checkpoint is saved.", 409)
                self._apply(snapshot, "legacy-import")
            for snapshot in snapshots:
                if digest(self.files.safe_file("projects/"+snapshot["id"]+"/project-state.json").read_bytes()) != snapshot["hash"]:
                    raise ServiceError("A project changed during import. No partial import was committed.", 409)
        return [self.report(snapshot) for snapshot in snapshots]

    def reconcile(self, project):
        self.flush_export(project)
        file = self.files.safe_file("projects/"+project+"/project-state.json")
        existing = self.row(project)
        if file.exists() and (not existing or existing["checkpoint_hash"] != digest(file.read_bytes())):
            snapshot = self.scan(project)
            with self.transaction():
                self._apply(snapshot, "legacy-reconcile")
        elif not file.exists() and existing and existing["checkpoint"] is not None:
            atomic(file, existing["checkpoint"])

    def save_checkpoint(self, project, raw):
        self.reconcile(project)
        snapshot = self.scan(project, raw)
        file = self.files.safe_file("projects/"+project+"/project-state.json")
        previous = digest(file.read_bytes()) if file.exists() else None
        with self.transaction():
            self._apply(snapshot, "checkpoint")
            self.connection.execute("INSERT INTO pending_exports VALUES (?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET previous_hash=excluded.previous_hash,target_hash=excluded.target_hash,checkpoint=excluded.checkpoint",
                (project, previous, snapshot["hash"], raw))
        self.flush_export(project)
        return {"size": len(raw), "sha256": snapshot["hash"]}

    def flush_export(self, project):
        row = self.connection.execute("SELECT * FROM pending_exports WHERE project_id=?", (project,)).fetchone()
        if not row:
            return
        file = self.files.safe_file("projects/"+project+"/project-state.json")
        current = digest(file.read_bytes()) if file.exists() else None
        if current not in (row["previous_hash"], row["target_hash"]):
            raise ServiceError("Checkpoint conflict for "+project+". SQLite and the external file were both retained for recovery.", 409)
        if current != row["target_hash"]:
            atomic(file, row["checkpoint"])
        with self.transaction():
            self.connection.execute("DELETE FROM pending_exports WHERE project_id=?", (project,))
            self.connection.execute("UPDATE files SET mtime_ns=? WHERE project_id=? AND path='project-state.json'", (file.stat().st_mtime_ns, project))

    def recover_exports(self):
        for row in self.connection.execute("SELECT project_id FROM pending_exports").fetchall():
            self.flush_export(row[0])

    def checkpoint(self, project):
        self.reconcile(project)
        row = self.row(project)
        if not row or row["checkpoint"] is None:
            raise FileNotFoundError("Project checkpoint not found.")
        return bytes(row["checkpoint"])

    def refresh(self, project):
        self.reconcile(project)
        snapshot = self.scan(project)
        with self.transaction():
            self._apply(snapshot, "inventory-reconcile")

    def catalog(self, project):
        self.refresh(project)
        row = self.row(project)
        if not row:
            raise ServiceError("Project not found.", 404)
        tasks = [dict(task) for task in self.connection.execute(
            "SELECT kind,id,state,legacy_status,attempt,asset_path FROM tasks WHERE project_id=? AND active=1 ORDER BY kind,id", (project,))]
        return {"id": project, "revision": row["revision"], "schema": SCHEMA_VERSION, "tasks": tasks}

    def save_job(self, job):
        with self.transaction():
            self.ensure_project(job["project"])
            self.connection.execute("INSERT INTO render_jobs VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,details=excluded.details,updated_at=excluded.updated_at",
                (job["id"], job["project"], job["status"], compact(job), stamp()))

    def register_file(self, project, relative, data):
        path = relative.removeprefix("projects/"+project+"/")
        stat = self.files.safe_file(relative).stat()
        sha = digest(data)
        with self.transaction():
            self.ensure_project(project)
            self.connection.execute("INSERT INTO files VALUES (?,?,?,?,?) ON CONFLICT(project_id,path) DO UPDATE SET sha256=excluded.sha256,bytes=excluded.bytes,mtime_ns=excluded.mtime_ns", (project, path, sha, len(data), stat.st_mtime_ns))
            kind = {"audio": "audio", "images": "image", "videos": "video", "output": "output"}.get(path.split("/")[0])
            if kind:
                self.connection.execute("INSERT INTO assets VALUES (?,?,?,?,?,?) ON CONFLICT(project_id,path) DO UPDATE SET sha256=excluded.sha256,bytes=excluded.bytes,availability=excluded.availability", (project, path, kind, sha, len(data), "present" if data else "empty"))

    def load_jobs(self):
        return [json.loads(row[0]) for row in self.connection.execute("SELECT details FROM render_jobs")]

    def backup(self, target):
        destination = sqlite3.connect(target)
        try:
            self.connection.backup(destination)
        finally:
            destination.close()
        os.chmod(target, 0o600)

    def export(self, project, directory):
        row = self.row(project)
        if not row or row["checkpoint"] is None:
            raise ServiceError("Project checkpoint not found.", 404)
        directory = Path(directory)
        if directory.exists() and any(directory.iterdir()):
            raise ServiceError("Export destination must be empty.", 409)
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        atomic(directory / "project-state.json", row["checkpoint"])
        manifest = [dict(value) for value in self.connection.execute("SELECT path,sha256,bytes FROM files WHERE project_id=? ORDER BY path", (project,))]
        atomic(directory / "asset-manifest.json", compact(manifest))
        return {"id": project, "revision": row["revision"], "files": len(manifest)}
