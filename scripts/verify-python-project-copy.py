"""Read-only HTTP compatibility check on a disposable copy of existing projects."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import zlib

REPOSITORY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPOSITORY / "apps/backend/src"))
from fastapi.testclient import TestClient
from story_studio.api import create_app
from story_studio.repository import DATABASE_FILES


def inventory(root):
    return {str(file.relative_to(root)): hashlib.file_digest(file.open("rb"), "sha256").hexdigest()
        for file in root.rglob("*") if file.is_file() and not file.is_symlink() and
        file.relative_to(root).as_posix() not in DATABASE_FILES}


def main():
    root = Path(os.getenv("FLOW_STUDIO_HOME") or REPOSITORY / "youtube-automation").resolve()
    before = inventory(root)
    with tempfile.TemporaryDirectory(prefix="story-studio-python-verify-") as temporary:
        copy = Path(temporary) / "data"
        shutil.copytree(root, copy, ignore=lambda directory, names: [name for name in names if (Path(directory)/name).relative_to(root).as_posix() in DATABASE_FILES])
        if (root / "config/state.sqlite3").exists():
            source = sqlite3.connect((root / "config/state.sqlite3").as_uri()+"?mode=ro", uri=True)
            destination = sqlite3.connect(copy / "config/state.sqlite3")
            try:
                source.backup(destination)
            finally:
                source.close()
                destination.close()
        assert inventory(copy) == before, "Source changed during copy. Repeat after the workflow is paused."
        app = create_app(copy)
        checked = 0
        context_sizes = {}
        with TestClient(app) as client:
            service = app.state.service
            client.headers["X-Flow-Token"] = service.token
            for file in (copy / "projects").glob("*/project-state.json"):
                original = file.read_bytes()
                state = json.loads(original)
                from story_studio.cloud.contracts import canonical
                context = service.context.capture(state['id'], persist=False)
                assert context['state'] == state
                raw_context = canonical(context)
                packed_context = zlib.compress(raw_context, 9)
                assert len(raw_context) <= 8*1024*1024 and len(packed_context) <= 384*1024
                context_sizes[state['id']] = {'raw': len(raw_context), 'compressed': len(packed_context)}
                # Temporary access sessions belong only to this disposable test copy.
                # They do not read passwords, modify access records, or access Drive.
                session = service.access.issue(state["id"], b"temporary-test-key")
                headers = {"X-Project-Session": session["session"]}
                response = client.get(f"/v1/file/projects/{state['id']}/project-state.json", headers=headers)
                assert response.status_code == 200 and response.content == original
                for entries in (state.get("audio", {}), state.get("video", {})):
                    for entry in entries.values():
                        if entry.get("status") == "done":
                            response = client.head(f"/v1/file/projects/{state['id']}/{entry['file']}", headers=headers)
                            assert response.status_code == 200 and int(response.headers["content-length"]) > 0
                            checked += 1
                if (state.get("render") or {}).get("status") == "complete":
                    assert client.head(f"/v1/file/projects/{state['id']}/output/final.mp4", headers=headers).status_code == 200
        after = inventory(copy)
        assert all(after.get(file) == digest for file, digest in before.items()), "Python startup or reads changed a copied file."
        allowed = {"config/state.sqlite3", "config/state.sqlite3-wal", "config/state.sqlite3-shm", "config/python-runtime.lock"}
        assert set(after)-set(before) <= allowed, "Unexpected files were created."
    assert inventory(root) == before, "Original storage changed during verification."
    print(json.dumps({"unchanged_original_files": len(before), "completed_assets_readable_through_fastapi": checked,
        "project_state_bytes_preserved": True, "used_disposable_copy": True, "verified_context_sizes": context_sizes}))


if __name__ == "__main__":
    main()
