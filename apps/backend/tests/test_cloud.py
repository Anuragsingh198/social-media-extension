import asyncio
import hashlib
import json
from pathlib import Path
import sys
import uuid

import httpx
import pytest
from fastapi.testclient import TestClient

from story_studio.api import create_app
from story_studio.cloud.client import CloudSync
from story_studio.cloud.coordinator import create_cloud_app
from story_studio.cloud.transport import CloudTransport
from story_studio.service import CompanionService
from story_studio.storage import ServiceError

sys.path.insert(0, str(Path(__file__).parent))
from helpers.cloud_memory import MemoryMetadata, MemoryObjects

TOKEN_A, TOKEN_B = 'workspace-a-'+'a'*48, 'workspace-b-'+'b'*48
PASSWORD = 'existing-project-password'


def remote():
    metadata, objects = MemoryMetadata(), MemoryObjects()
    accounts = {hashlib.sha256(TOKEN_A.encode()).hexdigest(): 'account-a', hashlib.sha256(TOKEN_B.encode()).hexdigest(): 'account-b'}
    app = create_cloud_app(metadata, objects, accounts)
    return app, metadata, objects


async def device(root, app, token=TOKEN_A):
    service = CompanionService(root)
    transport = CloudTransport('https://cloud.example', token, httpx.AsyncClient(transport=httpx.ASGITransport(app=app)))
    service.cloud = CloudSync(service, transport)
    service.initialize()
    return service


async def populate(service, project='saved-project'):
    result = await service.access.create(project, PASSWORD)
    key = service.access.sessions[result['session']]['key']
    state = {'version': 1, 'id': project, 'title': 'कहानी 🎬', 'topic': 'Existing story', 'status': 'paused',
        'settings': {'ratio': '16:9', 'visualMode': 'image'}, 'render': None, 'logs': [], 'operations': {'story': 'done', 'scenes': 'done'},
        'audio': {'chunk_001': {'status': 'done', 'file': 'audio/chunk_001.wav', 'duration': 4}},
        'video': {'scene_001_shot_001': {'status': 'done', 'file': 'images/scene_001.png', 'displayDuration': 4, 'kind': 'image'},
            'scene_002_shot_001': {'status': 'inflight', 'base': 'scene_002_shot_001_r3', 'kind': 'image'}},
        'attempts': {'scene_002_shot_001': 3}, 'custom': {'keep': 'all unknown metadata'}}
    files = {'project-state.json': json.dumps(state, ensure_ascii=False).encode(), 'story.md': '# Story\n\nकहानी'.encode(),
        'audio/chunk_001.wav': b'existing-audio-bytes', 'images/scene_001.png': b'existing-image-bytes',
        'assets/visual-plan_chunk_001.json': b'{"scenes":[]}', 'subtitles/alignment.json': b'{"original":"alignment"}',
        'prompts/story-generation.md': b'original prompt'}
    for name, data in files.items():
        service.files.write('projects/'+project+'/'+name, data)
    service.repository.refresh(project)
    return key, state, files


def run(coroutine):
    return asyncio.run(coroutine)


def test_encrypted_backup_restores_completed_and_uncertain_assets_on_second_device(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, state, originals = await populate(a)
            result = await a.cloud.link('saved-project', key)
            cloud = result['cloudId']
            assert result['revision'] == 1
            restored = await b.cloud.restore(cloud, PASSWORD)
            assert restored['id'] == 'saved-project'
            after = json.loads(b.files.safe_file('projects/saved-project/project-state.json').read_bytes())
            assert after['audio'] == state['audio'] and after['video'] == state['video']
            assert after['attempts'] == state['attempts'] and after['custom'] == state['custom']
            for name, data in originals.items():
                if name != 'project-state.json':
                    assert b.files.safe_file('projects/saved-project/'+name).read_bytes() == data
                    assert a.files.safe_file('projects/saved-project/'+name).read_bytes() == data
            assert b.access.record('saved-project') == a.access.record('saved-project')
            assert (await b.access.unlock('saved-project', PASSWORD))['session']
            assert all(b'existing-audio-bytes' not in data and b'original prompt' not in data for data in objects.data.values())
            metadata_json = json.dumps(metadata.projects, default=str)
            assert a.token not in metadata_json and PASSWORD not in metadata_json
            assert a.access.record('saved-project')['verifier'] not in metadata_json
            assert 'chunk_001.wav' not in metadata_json
        finally:
            await a.close(); await b.close()
    run(scenario())


def test_cloud_workspace_isolation_and_wrong_password_leave_target_empty(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app, TOKEN_B)
        try:
            key, _, _ = await populate(a)
            result = await a.cloud.link('saved-project', key)
            assert await b.cloud.transport.json('GET', '/projects') == []
            with pytest.raises(ServiceError) as error:
                await b.cloud.restore(result['cloudId'], PASSWORD)
            assert error.value.status == 404
            b.cloud.transport.token = TOKEN_A
            with pytest.raises(ServiceError):
                await b.cloud.restore(result['cloudId'], 'a-wrong-project-password')
            assert not (b.files.root/'projects/saved-project').exists()
            assert not b.access.record('saved-project')
        finally:
            await a.close(); await b.close()
    run(scenario())


def test_interrupted_upload_uses_durable_outbox_and_never_publishes_partial_snapshot(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a = await device(tmp_path/'a', app)
        key, state, _ = await populate(a)
        objects.fail_after = 1
        try:
            with pytest.raises(ServiceError):
                await a.cloud.link('saved-project', key)
            cloud = a.cloud.linked('saved-project')['cloud_id']
            assert metadata.projects[cloud]['revision'] == 0
            assert a.cloud.store.pending('saved-project')
            assert json.loads(a.files.safe_file('projects/saved-project/project-state.json').read_bytes())['audio'] == state['audio']
        finally:
            await a.close()
        a = await device(tmp_path/'a', app)
        try:
            session = await a.access.unlock('saved-project', PASSWORD)
            key = a.access.sessions[session['session']]['key']
            objects.fail_after = None
            result = await a.cloud.sync('saved-project', key)
            assert result['revision'] == 1
            assert not a.cloud.store.pending('saved-project')
            count = objects.uploads
            assert (await a.cloud.sync('saved-project', key))['revision'] == 1
            assert objects.uploads == count
        finally:
            await a.close()
    run(scenario())


def test_two_devices_cannot_advance_the_same_run_and_stale_epoch_is_rejected(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, _, _ = await populate(a)
            cloud = (await a.cloud.link('saved-project', key))['cloudId']
            await b.cloud.restore(cloud, PASSWORD)
            await a.cloud.acquire('saved-project')
            old = a.cloud.leases['saved-project'].copy()
            with pytest.raises(ServiceError):
                await b.cloud.acquire('saved-project')
            metadata.projects[cloud]['lease']['expires'] = 0
            await b.cloud.acquire('saved-project')
            assert b.cloud.leases['saved-project']['epoch'] > old['epoch']
            with pytest.raises(ServiceError):
                await a.cloud.guard('saved-project', force=True)
            with pytest.raises(ServiceError):
                await a.cloud.release('saved-project')
            await b.cloud.release('saved-project')
        finally:
            await a.close(); await b.close()
    run(scenario())


def test_refresh_refuses_local_divergence_and_preserves_both_devices(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, _, _ = await populate(a)
            cloud = (await a.cloud.link('saved-project', key))['cloudId']
            await b.cloud.restore(cloud, PASSWORD)
            a.files.write('projects/saved-project/story.md', b'changed on first device')
            await a.cloud.sync('saved-project', key)
            b.files.write('projects/saved-project/story.md', b'local second-device edits')
            with pytest.raises(ServiceError) as error:
                await b.cloud.restore(cloud, PASSWORD, refresh=True)
            assert error.value.status == 409
            assert b.files.safe_file('projects/saved-project/story.md').read_bytes() == b'local second-device edits'
            assert a.files.safe_file('projects/saved-project/story.md').read_bytes() == b'changed on first device'
            with pytest.raises(ServiceError):
                await b.cloud.sync('saved-project', (await_key(b)))
        finally:
            await a.close(); await b.close()
    def await_key(service):
        return next(iter(service.access.sessions.values()))['key'] if service.access.sessions else b'x'*32
    run(scenario())


def test_corrupted_download_never_replaces_local_project(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, _, _ = await populate(a)
            cloud = (await a.cloud.link('saved-project', key))['cloudId']
            objects.corrupt = True
            with pytest.raises(ServiceError):
                await b.cloud.restore(cloud, PASSWORD)
            assert not (b.files.root/'projects/saved-project').exists()
        finally:
            await a.close(); await b.close()
    run(scenario())


def test_storage_budget_failure_retains_original_audio_images_and_outbox(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        metadata.quota = 50
        a = await device(tmp_path/'a', app)
        try:
            key, state, originals = await populate(a)
            with pytest.raises(ServiceError):
                await a.cloud.link('saved-project', key)
            assert a.cloud.store.pending('saved-project')
            for name in ['audio/chunk_001.wav', 'images/scene_001.png']:
                assert a.files.safe_file('projects/saved-project/'+name).read_bytes() == originals[name]
            assert json.loads(a.files.safe_file('projects/saved-project/project-state.json').read_bytes())['video'] == state['video']
        finally:
            await a.close()
    run(scenario())


def test_refresh_of_unchanged_device_preserves_a_backup_and_exact_new_files(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, _, _ = await populate(a)
            cloud = (await a.cloud.link('saved-project', key))['cloudId']
            await b.cloud.restore(cloud, PASSWORD)
            before = b.files.safe_file('projects/saved-project/story.md').read_bytes()
            a.files.write('projects/saved-project/story.md', b'new cloud story')
            await a.cloud.sync('saved-project', key)
            await b.cloud.restore(cloud, PASSWORD, refresh=True)
            assert b.files.safe_file('projects/saved-project/story.md').read_bytes() == b'new cloud story'
            backups = list((b.files.root/'config/cloud-local-backups').glob('*/story.md'))
            assert len(backups) == 1 and backups[0].read_bytes() == before
            assert not b.cloud.store.journals()
        finally:
            await a.close(); await b.close()
    run(scenario())


def test_restore_journal_recovers_after_project_was_moved_to_backup(tmp_path, monkeypatch):
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, _, _ = await populate(a)
            cloud = (await a.cloud.link('saved-project', key))['cloudId']
            await b.cloud.restore(cloud, PASSWORD)
            a.files.write('projects/saved-project/story.md', b'new cloud story')
            await a.cloud.sync('saved-project', key)
            original = b.cloud.publish_restore
            def interrupted(identity, journal):
                target = b.files.root/'projects/saved-project'
                backup = b.files.root/'config/cloud-local-backups'/identity
                backup.parent.mkdir(parents=True, exist_ok=True)
                target.rename(backup)
                raise ServiceError('Simulated power loss')
            b.cloud.publish_restore = interrupted
            with pytest.raises(ServiceError):
                await b.cloud.restore(cloud, PASSWORD, refresh=True)
            assert b.cloud.store.journals()
            b.cloud.publish_restore = original
            b.cloud.initialize()
            assert b.files.safe_file('projects/saved-project/story.md').read_bytes() == b'new cloud story'
            assert not b.cloud.store.journals()
        finally:
            await a.close(); await b.close()
    run(scenario())


def test_local_http_checkpoint_waits_for_cloud_receipt_before_next_paid_action(tmp_path):
    app, metadata, objects = remote()
    local = create_app(tmp_path/'local')
    service = local.state.service
    transport = CloudTransport('https://cloud.example', TOKEN_A, httpx.AsyncClient(transport=httpx.ASGITransport(app=app)))
    service.cloud = CloudSync(service, transport)
    with TestClient(local) as client:
        key, state, _ = client.portal.call(populate, service)
        result = client.portal.call(service.cloud.link, 'saved-project', key)
        session = service.access.issue('saved-project', key)['session']
        h = {'X-Flow-Token': service.token, 'X-Project-Session': session}
        state = json.loads(service.repository.checkpoint('saved-project'))
        state['audio']['chunk_002'] = {'status': 'inflight', 'base': 'chunk_002'}
        response = client.put('/v1/file/projects/saved-project/project-state.json', headers=h, content=json.dumps(state))
        assert response.status_code == 200, response.text
        receipt = response.json()
        assert receipt['cloudJob']
        for _ in range(100):
            job = client.get('/v1/cloud/jobs/'+receipt['cloudJob'], headers=h).json()
            if job['status'] != 'running':
                break
            import time
            time.sleep(.005)
        assert job['status'] == 'complete', job
        assert metadata.projects[result['cloudId']]['revision'] == 2
        assert not service.access.active('saved-project')
        # The request's private temporary lease was never exposed to the panel.
        assert 'lease' not in receipt


def test_lost_publication_response_is_reconciled_without_a_second_revision(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a = await device(tmp_path/'a', app)
        try:
            key, _, _ = await populate(a)
            original = a.cloud.transport.json
            lost = {'once': False}
            async def request(method, path, data=None):
                result = await original(method, path, data)
                if path.endswith('/snapshots') and not lost['once']:
                    lost['once'] = True
                    raise ServiceError('Simulated lost response', 503)
                return result
            a.cloud.transport.json = request
            with pytest.raises(ServiceError):
                await a.cloud.link('saved-project', key)
            identity = a.cloud.linked('saved-project')['cloud_id']
            assert metadata.projects[identity]['revision'] == 1
            a.cloud.transport.json = original
            assert (await a.cloud.load_context('saved-project', key))['source'] == 'mongodb'
            assert (await a.cloud.sync('saved-project', key))['revision'] == 1
            assert metadata.projects[identity]['revision'] == 1
            assert not a.cloud.store.pending('saved-project')
        finally:
            await a.close()
    run(scenario())


def test_workflow_losing_cloud_ownership_pauses_and_keeps_completed_assets(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, state, _ = await populate(a)
            cloud = (await a.cloud.link('saved-project', key))['cloudId']
            await b.cloud.restore(cloud, PASSWORD)
            session = next(iter(a.access.sessions))
            await a.workflows.start('saved-project', 'profile-a', session, key)
            await a.workflows.tick()
            delivery = await a.workflows.claim('saved-project', 'profile-a', session)
            metadata.projects[cloud]['lease']['expires'] = 0
            await b.cloud.acquire('saved-project')
            a.cloud.leases['saved-project']['renewed'] = 0
            await a.workflows.tick()
            await asyncio.gather(*list(a.workflows.finalizers))
            assert not a.workflows.public('saved-project')['active']
            assert a.workflows.command(delivery['command']['id'])['status'] == 'uncertain'
            saved = a.workflows.state('saved-project')
            assert saved['audio'] == state['audio'] and saved['video'] == state['video']
            await b.cloud.release('saved-project')
        finally:
            await a.close(); await b.close()
    run(scenario())


def test_lost_lease_response_can_retry_the_same_durable_acquisition(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a = await device(tmp_path/'a', app)
        try:
            key, _, _ = await populate(a)
            await a.cloud.link('saved-project', key)
            original = a.cloud.transport.json
            async def lost(method, path, data=None):
                value = await original(method, path, data)
                if path.endswith('/lease/acquire'):
                    raise ServiceError('Lost acquisition response', 503)
                return value
            a.cloud.transport.json = lost
            with pytest.raises(ServiceError):
                await a.cloud.acquire('saved-project')
            a.cloud.transport.json = original
            await a.cloud.acquire('saved-project')
            await a.cloud.release('saved-project')
        finally:
            await a.close()
    run(scenario())


def test_mongo_uri_credentials_are_escaped_without_double_encoding():
    from story_studio.cloud.providers import mongo_uri_with_escaped_credentials
    assert mongo_uri_with_escaped_credentials('mongodb+srv://name:a@b#c+d%20@cluster.example/test') == 'mongodb+srv://name:a%40b%23c%2Bd%20@cluster.example/test'
    assert mongo_uri_with_escaped_credentials('mongodb://name:already%40encoded@localhost/test') == 'mongodb://name:already%40encoded@localhost/test'
    assert mongo_uri_with_escaped_credentials('mongodb://localhost:27017') == 'mongodb://localhost:27017'


def test_video_larger_than_one_block_restores_exact_bytes(tmp_path):
    from story_studio.cloud.contracts import BLOCK
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, state, _ = await populate(a)
            video = b'v'*BLOCK+b'final-video-tail'
            a.files.write('projects/saved-project/videos/large.mp4', video)
            state['video']['long_clip'] = {'status': 'done', 'file': 'videos/large.mp4', 'kind': 'video', 'duration': 10}
            a.repository.save_checkpoint('saved-project', json.dumps(state).encode())
            cloud = (await a.cloud.link('saved-project', key))['cloudId']
            cache = json.loads(a.cloud.linked('saved-project')['file_cache'])
            assert len(cache['videos/large.mp4']['parts']) == 2
            await b.cloud.restore(cloud, PASSWORD)
            assert b.files.safe_file('projects/saved-project/videos/large.mp4').read_bytes() == video
        finally:
            await a.close(); await b.close()
    run(scenario())


def test_refresh_detects_file_edits_made_while_cloud_download_is_in_progress(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, _, _ = await populate(a)
            cloud = (await a.cloud.link('saved-project', key))['cloudId']
            await b.cloud.restore(cloud, PASSWORD)
            a.files.write('projects/saved-project/story.md', b'new remote version')
            await a.cloud.sync('saved-project', key)
            original = b.cloud.read_parts
            async def downloading(key, cloud, name, parts):
                if name == 'story.md':
                    b.files.write('projects/saved-project/story.md', b'edited locally during download')
                async for part in original(key, cloud, name, parts):
                    yield part
            b.cloud.read_parts = downloading
            with pytest.raises(ServiceError) as error:
                await b.cloud.restore(cloud, PASSWORD, refresh=True)
            assert error.value.status == 409
            assert b.files.safe_file('projects/saved-project/story.md').read_bytes() == b'edited locally during download'
        finally:
            await a.close(); await b.close()
    run(scenario())
