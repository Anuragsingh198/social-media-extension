import asyncio
import json
from pathlib import Path

from fastapi.testclient import TestClient
from story_studio.api import create_app


def test_video_download_import_is_authorized_verified_and_cannot_overwrite_another_clip(tmp_path,monkeypatch):
    downloads=tmp_path/'downloads';downloads.mkdir()
    monkeypatch.setenv('FLOW_STUDIO_DOWNLOADS',str(downloads))
    app=create_app(tmp_path/'data')
    with TestClient(app) as client:
        service=app.state.service
        created=client.portal.call(service.access.create,'project','existing-project-password')
        state={'id':'project','version':1,'title':'Saved','operations':{},'audio':{},'video':{'shot':{'status':'inflight','kind':'video','base':'shot_r2'}}}
        service.repository.save_checkpoint('project',json.dumps(state).encode())
        token={'X-Flow-Token':service.token};headers={**token,'X-Project-Session':created['session']}
        source=downloads/'clip.mp4'
        client.portal.call(service.media.run,'ffmpeg',['-v','error','-y','-f','lavfi','-i','color=c=blue:s=64x64:r=30','-t','0.3','-c:v','libx264','-pix_fmt','yuv420p',source])
        payload={'project':'project','base':'shot_r2','source':str(source)}
        assert client.post('/v1/import-visual-download',headers=token,json=payload).status_code==403
        imported=client.post('/v1/import-visual-download',headers=headers,json=payload)
        assert imported.status_code==200,imported.text
        assert 'video' in imported.json()['streams']
        stored=service.files.safe_file('projects/project/videos/shot_r2.mp4').read_bytes()
        assert stored==source.read_bytes()
        assert client.post('/v1/import-visual-download',headers=headers,json=payload).status_code==200
        client.portal.call(service.media.run,'ffmpeg',['-v','error','-y','-f','lavfi','-i','color=c=red:s=64x64:r=30','-t','0.3','-c:v','libx264','-pix_fmt','yuv420p',source])
        assert client.post('/v1/import-visual-download',headers=headers,json=payload).status_code==409
        assert service.files.safe_file('projects/project/videos/shot_r2.mp4').read_bytes()==stored
        assert json.loads(service.repository.checkpoint('project'))['video']['shot']['status']=='inflight' # Domain recovery confirms completion separately.
        assert client.post('/v1/import-visual-download',headers=headers,json={**payload,'source':str(tmp_path/'elsewhere.mp4')}).status_code==400
        assert client.post('/v1/import-visual-download',headers=headers,json={**payload,'base':'../escape'}).status_code==400
        source.write_bytes(b'not a video')
        assert client.post('/v1/import-visual-download',headers=headers,json=payload).status_code==400
        assert service.files.safe_file('projects/project/videos/shot_r2.mp4').read_bytes()==stored
