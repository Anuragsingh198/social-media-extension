"""Inspect, back up and import existing project metadata without moving media."""
import argparse
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
from datetime import datetime, timezone

REPOSITORY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPOSITORY / "apps/backend/src"))
from story_studio.repository import DATABASE_FILES, SqliteRepository
from story_studio.runtime_lock import RuntimeLock
from story_studio.storage import ProjectFiles, ServiceError, atomic


def hashes(root):
    return {str(file.relative_to(root)): SqliteRepository.hash_file(file) for file in root.rglob("*")
        if file.is_file() and not file.is_symlink() and file.relative_to(root).as_posix() not in DATABASE_FILES}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=os.getenv("FLOW_STUDIO_HOME") or str(REPOSITORY / "youtube-automation"))
    parser.add_argument("--apply", action="store_true", help="Create a verified backup and commit the SQLite import")
    parser.add_argument("--backup-dir")
    parser.add_argument("--export-project")
    parser.add_argument("--output")
    args = parser.parse_args()
    files = ProjectFiles(args.root)
    repository = SqliteRepository(files)
    if not files.root.is_dir():
        raise ServiceError("Storage root does not exist.")
    if args.export_project:
        if not args.output or not repository.path.exists():
            raise ServiceError("Provide --output and an existing migrated database.")
        repository.connection = sqlite3.connect(repository.path.as_uri()+"?mode=ro", uri=True, isolation_level=None)
        repository.connection.row_factory = sqlite3.Row
        try:
            print(json.dumps(repository.export(args.export_project, args.output), indent=2))
        finally:
            repository.close()
        return
    if not args.apply:
        # Scan source files without opening SQLite, including an existing WAL database.
        # Even read-only SQLite connections can create coordination sidecars.
        try:
            reports = [repository.report(repository.scan(file.parent.name)) for file in sorted((files.root / "projects").glob("*/project-state.json"))]
            print(json.dumps({"mode": "dry-run", "projects": reports, "media_moved": False}, indent=2))
        finally:
            repository.close()
        return
    owner = RuntimeLock(files.contained(["config", "python-runtime.lock"]))
    owner.acquire()
    try:
        before = hashes(files.root)
        backup = Path(args.backup_dir).resolve() if args.backup_dir else files.root.parent / ".local-backups" / ("before-sqlite-"+datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ"))
        if backup.is_relative_to(files.root):
            raise ServiceError("Backup directory must be outside the storage root.")
        backup.mkdir(parents=True, mode=0o700)
        destination = backup / "data"
        shutil.copytree(files.root, destination, ignore=lambda directory, names: [name for name in names if (Path(directory)/name).relative_to(files.root).as_posix() in DATABASE_FILES])
        if hashes(destination) != before or hashes(files.root) != before:
            raise ServiceError("Storage changed during backup. No import was committed. Retry after stopping its workflow.", 409)
        atomic(backup / "inventory.json", json.dumps(before, indent=2))
        existed = repository.path.exists()
        repository.open()
        if existed:
            repository.backup(backup / "state.sqlite3")
        repository.recover_exports()
        reports = repository.import_all()
        if hashes(files.root) != before:
            raise ServiceError("Legacy files changed during migration. The database and backup were retained for review.", 409)
        integrity = repository.connection.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise ServiceError("Database integrity verification failed.")
        result = {"mode": "committed", "database": str(repository.path), "backup": str(backup), "projects": reports,
            "verified_original_files": len(before), "media_moved": False, "integrity": integrity}
        atomic(backup / "migration-report.json", json.dumps(result, indent=2))
        print(json.dumps(result, indent=2))
    finally:
        repository.close()
        owner.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
