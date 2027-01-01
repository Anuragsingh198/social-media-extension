import json
from pathlib import Path
import sqlite3
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

from story_studio.api import create_app
from story_studio.repository import SqliteRepository
from story_studio.storage import ProjectFiles, REPOSITORY, ServiceError, atomic


def fixture_project(files, project="legacy"):
    state = {"version": 1, "id": project, "title": "कहानी 🎬", "status": "paused", "settings": {"visualMode": "image"},
        "logs": [], "operations": {"story": "done", "scenes": "done"}, "attempts": {"shot_pending": 3},
        "audio": {"chunk_001": {"status": "done", "file": "audio/chunk_001.wav", "base": "chunk_001", "duration": 4}},
        "video": {"shot_saved": {"status": "done", "kind": "image", "file": "images/shot_saved.png", "displayDuration": 4},
            "shot_pending": {"status": "inflight", "kind": "image", "base": "shot_pending_r3"}},
        "custom_legacy_field": {"text": "Keep every unknown field"}}
    scene = {"id": "scene_001", "narration": "कहानी", "sequence_id": "one", "continuity": {"camera": "wide"}}
    plan = {"chunks": [{"id": "chunk_001", "text": "कहानी", "scenes": [scene]}]}
    prefix = "projects/"+project+"/"
    for name, data in {"audio/chunk_001.wav": b"existing-audio", "images/shot_saved.png": b"existing-image",
        "story.md": "# Story\n\nकहानी".encode(), "scenes.md": ("# Scenes\n```flow-scenes-json\n"+json.dumps(plan)+"\n```\n").encode(),
        "assets/visual-plan_chunk_001.json": json.dumps({"scenes": [{"id": "scene_001", "shots": [{"type": "image", "prompt": "A room", "narration": "कहानी"}]}]}).encode()}.items():
        files.write(prefix+name, data)
    raw = json.dumps(state, ensure_ascii=False, indent=2).encode()+b"\n"
    files.write(prefix+"project-state.json", raw)
    return state, raw


@pytest.fixture
def repository(tmp_path):
    files = ProjectFiles(tmp_path / "data")
    files.initialize()
    repo = SqliteRepository(files).open()
    yield repo
    repo.close()


def test_import_preserves_raw_checkpoint_assets_attempts_and_continuity(repository):
    repo = repository
    state, raw = fixture_project(repo.files)
    before = {p: p.read_bytes() for p in (repo.files.root / "projects").rglob("*") if p.is_file()}
    report = repo.import_all()[0]
    assert report["completed_audio"] == 1 and report["completed_visuals"] == 1
    assert report["uncertain"] == ["shot_pending"] and report["blocked"] == []
    assert repo.checkpoint("legacy") == raw
    assert all(p.read_bytes() == content for p, content in before.items())
    task = repo.connection.execute("SELECT * FROM tasks WHERE id='shot_saved'").fetchone()
    assert task["state"] == "completed" and json.loads(task["details"])["displayDuration"] == 4
    attempt = repo.connection.execute("SELECT * FROM task_attempts WHERE task_id='shot_pending'").fetchone()
    assert attempt["attempt"] == 3 and attempt["base"] == "shot_pending_r3" and attempt["state"] == "uncertain"
    assert repo.connection.execute("SELECT count(*) FROM chunks").fetchone()[0] == 1
    assert repo.connection.execute("SELECT count(*) FROM scenes").fetchone()[0] == 1
    assert repo.connection.execute("SELECT count(*) FROM shots").fetchone()[0] == 1
    assert repo.connection.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


def test_repeated_import_and_restart_do_not_duplicate_rows(repository):
    repo = repository
    fixture_project(repo.files)
    repo.import_all()
    tables = ["projects", "tasks", "task_attempts", "revisions", "migrations", "events", "assets", "documents"]
    before = {name: repo.connection.execute("SELECT count(*) FROM "+name).fetchone()[0] for name in tables}
    repo.close()
    repo.open()
    repo.import_all()
    assert before == {name: repo.connection.execute("SELECT count(*) FROM "+name).fetchone()[0] for name in tables}


def test_missing_completed_file_blocks_without_resetting_legacy_status(repository):
    repo = repository
    _, raw = fixture_project(repo.files)
    (repo.files.root / "projects/legacy/images/shot_saved.png").unlink()
    report = repo.import_all()[0]
    assert report["blocked"] == ["shot_saved"]
    assert repo.checkpoint("legacy") == raw
    row = repo.connection.execute("SELECT state,legacy_status FROM tasks WHERE id='shot_saved'").fetchone()
    assert tuple(row) == ("blocked", "done")


def test_database_commit_recovers_interrupted_checkpoint_export(repository, monkeypatch):
    repo = repository
    state, original = fixture_project(repo.files)
    repo.import_all()
    state["status"] = "stopped"
    updated = json.dumps(state).encode()
    with monkeypatch.context() as patch:
        patch.setattr("story_studio.repository.atomic", lambda *args: (_ for _ in ()).throw(OSError("simulated disk interruption")))
        with pytest.raises(OSError):
            repo.save_checkpoint("legacy", updated)
    assert (repo.files.root / "projects/legacy/project-state.json").read_bytes() == original
    assert repo.row("legacy")["checkpoint"] == updated
    repo.close()
    repo.open()
    repo.recover_exports()
    assert (repo.files.root / "projects/legacy/project-state.json").read_bytes() == updated
    assert repo.connection.execute("SELECT count(*) FROM pending_exports").fetchone()[0] == 0


def test_external_conflict_preserves_both_versions_and_supports_export(repository, monkeypatch, tmp_path):
    repo = repository
    state, _ = fixture_project(repo.files)
    repo.import_all()
    state["status"] = "stopped"
    updated = json.dumps(state).encode()
    with monkeypatch.context() as patch:
        patch.setattr("story_studio.repository.atomic", lambda *args: (_ for _ in ()).throw(OSError("disk interruption")))
        with pytest.raises(OSError):
            repo.save_checkpoint("legacy", updated)
    external = json.dumps({**state, "title": "External change"}).encode()
    file = repo.files.root / "projects/legacy/project-state.json"
    atomic(file, external)
    with pytest.raises(ServiceError, match="conflict"):
        repo.recover_exports()
    assert file.read_bytes() == external and repo.row("legacy")["checkpoint"] == updated
    repo.export("legacy", tmp_path / "export")
    assert (tmp_path / "export/project-state.json").read_bytes() == updated


def test_legacy_external_changes_reconcile_and_keep_revision_history(repository):
    repo = repository
    state, original = fixture_project(repo.files)
    repo.import_all()
    updated = json.dumps({**state, "title": "Changed by legacy backend"}).encode()
    atomic(repo.files.root / "projects/legacy/project-state.json", updated)
    assert repo.checkpoint("legacy") == updated
    assert repo.connection.execute("SELECT checkpoint FROM revisions WHERE revision=1").fetchone()[0] == original
    assert repo.row("legacy")["revision"] == 2


def test_invalid_project_rolls_back_the_entire_import(repository):
    repo = repository
    fixture_project(repo.files, "good")
    fixture_project(repo.files, "invalid")
    repo.files.write("projects/invalid/project-state.json", b'{"id":"another-project"}')
    with pytest.raises(ServiceError, match="does not match"):
        repo.import_all()
    assert repo.connection.execute("SELECT count(*) FROM projects").fetchone()[0] == 0


def test_backup_is_an_independent_sqlite_snapshot(repository, tmp_path):
    repo = repository
    state, original = fixture_project(repo.files)
    repo.import_all()
    repo.backup(tmp_path / "backup.sqlite3")
    repo.save_checkpoint("legacy", json.dumps({**state, "status": "stopped"}).encode())
    with sqlite3.connect(tmp_path / "backup.sqlite3") as saved:
        assert saved.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert saved.execute("SELECT checkpoint FROM projects WHERE id='legacy'").fetchone()[0] == original


def test_dry_run_creates_no_files_and_apply_preserves_media(tmp_path):
    files = ProjectFiles(tmp_path / "data")
    files.initialize()
    _, original = fixture_project(files)
    inventory = lambda: {str(p.relative_to(files.root)): p.read_bytes() for p in files.root.rglob("*") if p.is_file()}
    before = inventory()
    command = [sys.executable, str(REPOSITORY / "scripts/migrate-projects.py"), "--root", str(files.root)]
    response = subprocess.run(command, check=True, capture_output=True)
    assert json.loads(response.stdout)["mode"] == "dry-run"
    assert inventory() == before
    response = subprocess.run([*command, "--apply", "--backup-dir", str(tmp_path / "backup")], check=True, capture_output=True)
    assert json.loads(response.stdout)["integrity"] == "ok"
    after = inventory()
    assert all(after[path] == data for path, data in before.items())
    assert (tmp_path / "backup/data/projects/legacy/project-state.json").read_bytes() == original
    database_inventory = inventory()
    response = subprocess.run(command, check=True, capture_output=True)
    assert json.loads(response.stdout)["projects"][0]["completed_audio"] == 1
    assert inventory() == database_inventory
    exported = tmp_path / "cli-export"
    subprocess.run([*command, "--export-project", "legacy", "--output", str(exported)], check=True, capture_output=True)
    assert (exported / "project-state.json").read_bytes() == original
    assert not (files.root / "config/state.sqlite3?mode=ro").exists()


def test_completed_jobs_survive_restart_without_resubmitting(tmp_path):
    root = tmp_path / "data"
    with TestClient(create_app(root)) as client:
        service = client.app.state.service
        service.repository.save_job({"id": "saved", "project": "legacy", "status": "complete", "progress": 100, "result": {"output": "output/final.mp4"}})
    with TestClient(create_app(root)) as client:
        service = client.app.state.service
        client.headers["X-Flow-Token"] = service.token
        assert client.get("/v1/jobs/saved").json()["status"] == "complete"
        assert not service.job_tasks


def test_interrupted_job_is_retained_for_review_without_regeneration(tmp_path):
    root = tmp_path / "data"
    with TestClient(create_app(root)) as client:
        client.app.state.service.repository.save_job({"id": "interrupted", "project": "legacy", "status": "running", "progress": 30})
    with TestClient(create_app(root)) as client:
        service = client.app.state.service
        assert service.jobs["interrupted"]["status"] == "failed"
        assert "interrupted" in service.jobs["interrupted"]["error"]
        assert not service.job_tasks


def test_second_python_backend_cannot_own_the_same_directory(tmp_path):
    with TestClient(create_app(tmp_path / "data")):
        with pytest.raises(ServiceError, match="Another Python companion"):
            with TestClient(create_app(tmp_path / "data")):
                pass


def test_legacy_render_job_id_and_final_output_remain_available_after_import(repository):
    repo = repository
    state, _ = fixture_project(repo.files)
    state["render"] = {"status": "complete", "job": "original-render-job"}
    repo.files.write("projects/legacy/output/final.mp4", b"existing-final-output")
    raw = json.dumps(state).encode()
    repo.files.write("projects/legacy/project-state.json", raw)
    repo.import_all()
    job = repo.load_jobs()[0]
    assert job["id"] == "original-render-job" and job["status"] == "complete"
    assert repo.checkpoint("legacy") == raw


def test_catalog_requires_project_access_and_reports_missing_files(tmp_path):
    files = ProjectFiles(tmp_path / "data")
    files.initialize()
    fixture_project(files)
    with TestClient(create_app(files.root)) as client:
        service = client.app.state.service
        client.headers["X-Flow-Token"] = service.token
        session = client.post("/v1/access/protect", json={"id": "legacy", "password": "synthetic-password"}).json()["session"]
        assert client.get("/v1/catalog/legacy").status_code == 403
        (files.root / "projects/legacy/images/shot_saved.png").unlink()
        result = client.get("/v1/catalog/legacy", headers={"X-Project-Session": session})
        assert result.status_code == 200
        task = next(t for t in result.json()["tasks"] if t["id"] == "shot_saved")
        assert task["state"] == "blocked" and task["legacy_status"] == "done"


def test_newer_database_schema_is_rejected_without_reinitializing(tmp_path):
    files = ProjectFiles(tmp_path / "data")
    files.initialize()
    database = files.root / "config/state.sqlite3"
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE sentinel(value TEXT)")
        connection.execute("INSERT INTO sentinel VALUES ('keep')")
        connection.execute("PRAGMA user_version=99")
    with pytest.raises(ServiceError, match="newer"):
        SqliteRepository(files).open()
    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT value FROM sentinel").fetchone()[0] == "keep"
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 99
