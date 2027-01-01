import asyncio
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess

import httpx
import pytest
from fastapi.testclient import TestClient

from story_studio.api import create_app
from story_studio.storage import REPOSITORY, ServiceError, js_length
from story_studio.media import js_round


@pytest.fixture(autouse=True)
def no_live_provider_credentials(monkeypatch):
    for key in ("ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "ELEVENLABS_API_KEY", "GOOGLE_DRIVE_CLIENT_ID", "GOOGLE_DRIVE_CLIENT_SECRET", "FLOW_STUDIO_VAULT_KEY"):
        monkeypatch.delenv(key, raising=False)


@pytest.fixture
def backend(tmp_path):
    app = create_app(tmp_path / "data")
    with TestClient(app) as client:
        client.headers["X-Flow-Token"] = app.state.service.token
        yield client, app.state.service


def test_origin_auth_protocol_and_preflight(backend):
    client, service = backend
    assert client.get("/v1/projects", headers={"X-Flow-Token": "bad"}).status_code == 401
    assert client.get("/v1/projects", headers={"Origin": "https://example.com"}).status_code == 403
    origin = "chrome-extension://"+"a"*32
    response = client.options("/v1/file/projects/x/story.md", headers={"Origin": origin, "X-Flow-Token": ""})
    assert response.status_code == 204
    assert response.headers["X-Flow-Studio-Protocol"] == "4"
    assert response.headers["Access-Control-Allow-Origin"] == origin


def test_atomic_binary_unicode_and_symlink_containment(backend, tmp_path):
    client, service = backend
    content = "# कहानी\n\nयह कहानी 🎬 है।".encode()
    file = "/v1/file/projects/test/story.md"
    response = client.put(file, content=content)
    assert response.json() == {"size": len(content), "sha256": hashlib.sha256(content).hexdigest()}
    assert client.get(file).content == content
    assert client.head(file).headers["content-length"] == str(len(content))
    outside = tmp_path / "outside.txt"
    outside.write_text("private")
    (service.files.root / "projects/test/escape.md").symlink_to(outside)
    assert client.get("/v1/file/projects/test/escape.md").status_code == 400
    (service.files.root / "projects/test/catalog.md").symlink_to(service.files.root / "config/state.sqlite3")
    assert client.get("/v1/file/projects/test/catalog.md").status_code == 400
    assert client.get("/v1/file/config/companion-token").status_code == 400
    assert not list((service.files.root / "projects/test").glob("*.tmp"))


def test_native_password_records_work_in_both_runtimes(backend):
    client, service = backend
    password = "कहानी 🎬 existing password"
    code = "const {createAccess}=require('./companion/project-access');createAccess(process.argv[1]).create('from-node',process.argv[2]).then(()=>process.stdout.write('ok'));"
    subprocess.run(["node", "-e", code, str(service.files.root), password], cwd=REPOSITORY, check=True, capture_output=True)
    record = service.access.record_path("from-node").read_bytes()
    assert client.post("/v1/access/unlock", json={"id": "from-node", "password": password}).status_code == 200
    assert service.access.record_path("from-node").read_bytes() == record
    assert client.post("/v1/access/create", json={"id": "from-python", "password": password}).status_code == 200
    code = "const {createAccess}=require('./companion/project-access');createAccess(process.argv[1]).unlock('from-python',process.argv[2]).then(()=>process.stdout.write('ok'));"
    result = subprocess.run(["node", "-e", code, str(service.files.root), password], cwd=REPOSITORY, check=True, capture_output=True)
    assert result.stdout == b"ok"


def test_expired_owner_release_never_releases_replacement(backend):
    _, service = backend
    first = service.access.acquire("project", "one")
    service.access.leases["project"]["expires"] = 0
    service.access.begin_release("project", first)
    second = service.access.acquire("project", "two")
    with pytest.raises(ServiceError, match="replaced"):
        service.access.begin_release("project", first)
    service.access.release("project", first)
    assert service.access.active("project")["token"] == second


def test_provider_requests_are_saved_without_automatic_retries(backend, monkeypatch):
    client, service = backend
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-only")
    monkeypatch.setenv("ANTHROPIC_MODEL", "test-model")
    requests = []
    def respond(request):
        requests.append(request)
        return httpx.Response(200, json={"content": [{"type": "text", "text": "# कहानी\n\nHello."}], "stop_reason": "end_turn"})
    service.http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    response = client.post("/v1/claude", json={"project": "test", "task": "story", "prompt": "A story"})
    assert response.status_code == 200
    assert (service.files.root / "projects/test/assets/story-response.txt").read_text() == response.json()["text"]
    assert len(requests) == 1
    def timeout(request):
        requests.append(request)
        raise httpx.ReadTimeout("test timeout")
    service.http = httpx.AsyncClient(transport=httpx.MockTransport(timeout))
    response = client.post("/v1/claude", json={"project": "test", "task": "story", "prompt": "A story"})
    assert response.status_code == 502 and "may have been submitted" in response.json()["error"]
    assert len(requests) == 2


def test_elevenlabs_settings_alignment_and_utf16_limit(backend, monkeypatch):
    client, service = backend
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-only")
    sent = []
    def respond(request):
        sent.append(json.loads(request.content))
        return httpx.Response(200, json={"audio_base64": base64.b64encode(b"test-audio").decode(),
            "alignment": {"characters": ["ह"], "character_start_times_seconds": [0]}})
    service.http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    data = {"project": "test", "chunkId": "chunk_001", "voiceId": "Voice123", "text": "ह", "settings": {"stability": 0.3}}
    assert client.post("/v1/tts", json=data).status_code == 200
    assert sent[0]["voice_settings"] == {"stability": 0.3}
    assert (service.files.root / "projects/test/audio/chunk_001.mp3").read_bytes() == b"test-audio"
    assert json.loads((service.files.root / "projects/test/subtitles/chunk_001-alignment.json").read_text())["characters"] == ["ह"]
    assert js_length("🎬"*2501) == 5002
    assert client.post("/v1/tts", json={**data, "text": "🎬"*2501}).status_code == 400
    assert len(sent) == 1


def test_rate_limit_preserves_retry_after(backend, monkeypatch):
    client, service = backend
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-only")
    monkeypatch.setenv("ANTHROPIC_MODEL", "test-model")
    service.http = httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(429, headers={"retry-after": "30"})))
    response = client.post("/v1/claude", json={"project": "test", "prompt": "A story"})
    assert response.status_code == 429 and response.json()["retryAfter"] == "30"


def test_removed_drive_routes_are_unavailable(backend):
    client, service = backend
    assert client.post('/v1/drive/status', json={}).status_code == 404
    assert not hasattr(service, 'drive')


def test_download_import_and_audio_normalization(backend, tmp_path, monkeypatch):
    if not shutil.which("ffmpeg"):
        pytest.skip("FFmpeg is required")
    client, service = backend
    downloads = tmp_path / "Downloads"
    downloads.mkdir()
    monkeypatch.setenv("FLOW_STUDIO_DOWNLOADS", str(downloads))
    source = downloads / "speech.mp3"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "0.2", str(source)], check=True)
    response = client.post("/v1/import-download", json={"project": "test", "base": "chunk_001", "source": str(source)})
    assert response.status_code == 200 and "audio" in response.json()["streams"]
    response = client.post("/v1/normalize-audio", json={"project": "test", "file": "audio/chunk_001.mp3"})
    assert response.status_code == 200 and response.json()["file"] == "audio/chunk_001.wav"
    assert response.json()["duration"] > 0
    assert client.post("/v1/import-download", json={"project": "test", "base": "x", "source": str(tmp_path / "outside.mp3")}).status_code == 400


def test_failed_render_preserves_the_previous_final_video(backend):
    client, service = backend
    file = service.files.safe_file("projects/test/output/final.mp4")
    file.parent.mkdir(parents=True)
    file.write_bytes(b"existing-completed-output")
    response = client.post("/v1/render", json={"project": "test", "audio": ["audio/missing.wav"], "segments": [{"type": "image", "file": "images/missing.png", "duration": 1}]})
    job = response.json()["id"]
    import time
    for _ in range(100):
        state = client.get("/v1/jobs/"+job).json()
        if state["status"] != "running":
            break
        time.sleep(0.03)
    assert state["status"] == "failed"
    assert file.read_bytes() == b"existing-completed-output"


def test_rounding_matches_javascript_frame_boundaries():
    assert js_round(0.5) == 1
    assert js_round(2.5) == 3
    assert sum(js_round((i+1)*0.35*30)-js_round(i*0.35*30) for i in range(100)) == 1050


def test_launcher_refuses_busy_port_before_initializing_storage(tmp_path):
    import socket
    import sys
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        root = tmp_path / "must-not-be-created"
        result = subprocess.run([sys.executable, str(REPOSITORY / "companion/server.py")],
            env={**os.environ, "FLOW_STUDIO_HOME": str(root), "FLOW_STUDIO_PORT": str(listener.getsockname()[1])},
            capture_output=True, timeout=10)
        assert result.returncode != 0
        assert b"already in use" in result.stderr
        assert not root.exists()


def test_render_keeps_audio_effects_subtitles_and_frame_timing(backend):
    if not shutil.which("ffmpeg"):
        pytest.skip("FFmpeg is required")
    client, service = backend
    directory = service.files.root / "projects/mixed"
    for folder in ("audio", "images", "subtitles"):
        (directory / folder).mkdir(parents=True)
    def ff(args):
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *map(str, args)], check=True)
    ff(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "0.5", directory / "audio/narration.wav"])
    ff(["-f", "lavfi", "-i", "color=c=blue:s=320x180", "-frames:v", "1", "-threads", "1", directory / "images/still.png"])
    (directory / "subtitles/narration.srt").write_text("1\n00:00:00,000 --> 00:00:00,500\nHello\n")
    spec = {"project": "mixed", "audio": ["audio/narration.wav"],
        "segments": [{"type": "image", "file": "images/still.png", "duration": 0.5, "sequence": "one"}],
        "music": "audio/narration.wav", "musicVolume": 0.1,
        "effects": [{"file": "audio/narration.wav", "at": 0, "volume": 0.1}],
        "subtitles": "subtitles/narration.srt", "ratio": "9:16"}
    response = client.post("/v1/render", json=spec)
    assert response.status_code == 202
    import time
    for _ in range(300):
        result = client.get("/v1/jobs/"+response.json()["id"]).json()
        if result["status"] != "running":
            break
        time.sleep(0.02)
    assert result["status"] == "complete", result
    assert result["result"]["subtitleMode"] in ("burned", "selectable")
    probe = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(directory / "output/final.mp4")], check=True, capture_output=True).stdout)
    video = next(s for s in probe["streams"] if s["codec_type"] == "video")
    assert (video["width"], video["height"]) == (720, 1280)
    assert video["r_frame_rate"] == "30/1"
    assert abs(float(video["duration"])-0.5) <= 1/30
