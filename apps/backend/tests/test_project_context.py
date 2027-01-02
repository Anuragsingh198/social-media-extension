import asyncio
import copy
import json

import pytest
from fastapi.testclient import TestClient

from story_studio.api import create_app
from story_studio.cloud.context import decode
from story_studio.storage import ServiceError
from test_cloud import device, populate, remote, PASSWORD


def test_context_and_prompt_history_resume_on_another_device(tmp_path):
    async def scenario():
        app, metadata, objects = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, state, originals = await populate(a)
            linked = await a.cloud.link('saved-project', key)
            cloud = linked['cloudId']
            initial = await a.cloud.load_context('saved-project', key)
            assert initial['source'] == 'mongodb'
            original = initial['context']['prompts']['prompts']['story-generation.md']['active']
            current = a.context.edit('saved-project', 'story-generation.md', 'New story {{topic}}', original)
            assert current['version'] == 2
            await a.cloud.sync('saved-project', key)
            remote_snapshot = (await a.cloud.transport.json('GET', '/projects/'+cloud))['snapshot']
            assert 'original prompt' not in json.dumps(remote_snapshot)
            committed = await decode(a.cloud.codec, key, cloud, remote_snapshot['context'])
            assert committed['state']['audio'] == state['audio']
            assert committed['prompts']['prompts']['story-generation.md']['active'] == current['id']
            await b.cloud.restore(cloud, PASSWORD)
            unlocked = await b.access.unlock('saved-project', PASSWORD)
            bkey = b.access.sessions[unlocked['session']]['key']
            restored = await b.cloud.load_context('saved-project', bkey)
            assert restored['source'] == 'mongodb'
            assert restored['context']['prompts'] == committed['prompts']
            assert restored['context']['state']['video'] == state['video']
            for name in ('audio/chunk_001.wav', 'images/scene_001.png'):
                assert b.files.safe_file('projects/saved-project/'+name).read_bytes() == originals[name]
            # A newer committed revision refreshes a clean device without password re-entry.
            a.context.activate('saved-project', 'story-generation.md', original, current['id'])
            await a.cloud.sync('saved-project', key)
            refreshed = await b.cloud.load_context('saved-project', bkey)
            assert refreshed['source'] == 'mongodb' and refreshed['revision'] == 3
            assert b.files.safe_file('projects/saved-project/prompts/story-generation.md').read_bytes() == b'original prompt'
            assert b.cloud.inventory('saved-project')[1] == b.cloud.linked('saved-project')['baseline_hash']
            # Pending local edits and a newer MongoDB revision never silently overwrite either copy.
            b.context.edit('saved-project', 'story-generation.md', 'Device B {{topic}}', original)
            a.context.edit('saved-project', 'story-generation.md', 'Device A {{topic}}', original)
            await a.cloud.sync('saved-project', key)
            with pytest.raises(ServiceError, match='pending work'):
                await b.cloud.load_context('saved-project', bkey)
            assert b.files.safe_file('projects/saved-project/prompts/story-generation.md').read_text() == 'Device B {{topic}}'
        finally:
            await a.close(); await b.close()
    asyncio.run(scenario())


def test_legacy_cloud_context_migration_preserves_media_and_uncertain_tasks(tmp_path):
    async def scenario():
        app, metadata, _ = remote()
        a = await device(tmp_path/'a', app)
        try:
            key, state, originals = await populate(a)
            capture = a.context.capture
            a.context.capture = lambda project, persist=True: capture(project, persist=False)
            linked = await a.cloud.link('saved-project', key)
            a.context.capture = capture
            # Simulate the previous deployed format: same manifest, no inline context.
            for row in metadata.projects.values():
                row['current']['snapshot'].pop('context', None)
            loaded = await a.cloud.load_context('saved-project', key)
            assert loaded['source'] == 'mongodb' and loaded['revision'] == 2
            assert loaded['context']['state']['audio'] == state['audio']
            assert loaded['context']['state']['video'] == state['video']
            for name, raw in originals.items():
                if name != 'project-state.json':
                    assert a.files.safe_file('projects/saved-project/'+name).read_bytes() == raw
            assert not loaded['context']['prompts']['bindings']  # Do not invent historical provenance.
            snapshot = (await a.cloud.transport.json('GET', '/projects/'+linked['cloudId']))['snapshot']
            corrupted = copy.deepcopy(snapshot['context']); corrupted['sha256'] = '0'*64
            with pytest.raises(ServiceError, match='failed verification'):
                await decode(a.cloud.codec, key, linked['cloudId'], corrupted)
        finally:
            await a.close()
    asyncio.run(scenario())


def test_prompt_versions_are_immutable_and_generation_attempts_are_pinned(tmp_path):
    async def scenario():
        app, _, _ = remote()
        service = await device(tmp_path/'local', app)
        try:
            _, state, originals = await populate(service)
            first = service.context.import_prompts('saved-project')['prompts']['story-generation.md']['active']
            state['operations']['story'] = 'inflight'
            service.write('saved-project', '', 'projects/saved-project/project-state.json', json.dumps(state).encode())
            registry = service.context.read_registry('saved-project')
            assert registry['bindings']['story:1']['prompts']['story-generation.md'] == first
            second = service.context.edit('saved-project', 'story-generation.md', 'New {{topic}}', first)
            with pytest.raises(ServiceError, match='changed'):
                service.context.edit('saved-project', 'story-generation.md', 'stale', first)
            state['operations']['story'] = 'pending'
            service.write('saved-project', '', 'projects/saved-project/project-state.json', json.dumps(state).encode())
            state['attempts']['story'] = 2; state['operations']['story'] = 'inflight'
            service.write('saved-project', '', 'projects/saved-project/project-state.json', json.dumps(state).encode())
            registry = service.context.read_registry('saved-project')
            assert registry['bindings']['story:1']['prompts']['story-generation.md'] == first
            assert registry['bindings']['story:2']['prompts']['story-generation.md'] == second['id']
            assert registry['prompts']['story-generation.md']['versions'][0]['content'] == 'original prompt'
            assert state['audio']['chunk_001']['status'] == 'done'
            lease = service.access.acquire('saved-project', 'running')
            with pytest.raises(ServiceError, match='Stop'):
                service.write('saved-project', lease, 'projects/saved-project/prompts/story-generation.md', b'unsafe change')
            assert service.files.safe_file('projects/saved-project/audio/chunk_001.wav').read_bytes() == originals['audio/chunk_001.wav']
        finally:
            await service.close()
    asyncio.run(scenario())


def test_authenticated_prompt_endpoints_preserve_completed_state(tmp_path):
    app = create_app(tmp_path/'api')
    with TestClient(app) as client:
        service = app.state.service
        async def setup():
            created = await service.access.create('project', PASSWORD)
            state = {'id':'project','title':'Saved','settings':{},'operations':{},'audio':{},'video':{}}
            service.repository.save_checkpoint('project', json.dumps(state).encode())
            return created
        session = asyncio.run(setup())['session']
        token = {'X-Flow-Token':service.token}
        assert client.post('/v1/prompts/list', headers=token, json={'project':'project'}).status_code == 403
        headers = {**token, 'X-Project-Session':session}
        data = client.post('/v1/prompts/list', headers=headers, json={'project':'project'}).json()
        assert data['source'] == 'local-only'
        first = data['registry']['prompts']['story-generation.md']['active']
        saved = client.post('/v1/prompts/edit', headers=headers, json={'project':'project','name':'story-generation.md','content':'Edited {{topic}}','expected':first})
        assert saved.status_code == 200
        assert client.post('/v1/prompts/edit', headers=headers, json={'project':'project','name':'story-generation.md','content':'stale','expected':first}).status_code == 409
        assert client.post('/v1/prompts/default', headers=headers, json={'project':'project','name':'story-generation.md','expected':saved.json()['result']['id']}).status_code == 200
        assert json.loads(service.repository.checkpoint('project'))['audio'] == {}
        context = client.post('/v1/context/load', headers=headers, json={'project':'project'})
        assert context.status_code == 200 and 'verifier' not in context.text and 'salt' not in context.text


def test_prompt_edits_wait_for_verified_cloud_commit_and_legacy_save_is_versioned(tmp_path):
    import httpx
    import time
    from story_studio.cloud.client import CloudSync
    from story_studio.cloud.transport import CloudTransport
    from test_cloud import TOKEN_A
    remote_app, metadata, _ = remote()
    app = create_app(tmp_path/'api-cloud')
    service = app.state.service
    service.cloud = CloudSync(service, CloudTransport('https://cloud.example', TOKEN_A,
        httpx.AsyncClient(transport=httpx.ASGITransport(app=remote_app))))
    with TestClient(app) as client:
        key, state, originals = client.portal.call(populate, service)
        linked = client.portal.call(service.cloud.link, 'saved-project', key)
        session = service.access.issue('saved-project', key)['session']
        headers = {'X-Flow-Token':service.token,'X-Project-Session':session}
        first = service.context.read_registry('saved-project')['prompts']['story-generation.md']['active']
        result = client.post('/v1/prompts/edit', headers=headers, json={'project':'saved-project','name':'story-generation.md','expected':first,'content':'Cloud prompt {{topic}}'})
        assert result.status_code == 200, result.text
        def wait(receipt):
            assert receipt['cloudJob']
            for _ in range(200):
                job = client.get('/v1/cloud/jobs/'+receipt['cloudJob'], headers=headers).json()
                if job['status'] != 'running':
                    break
                time.sleep(.005)
            assert job['status'] == 'complete', job
            assert not service.access.active('saved-project')
        wait(result.json())
        assert metadata.projects[linked['cloudId']]['revision'] == 2
        # Existing Save master prompts writes retain their original receipt contract.
        written = client.put('/v1/file/projects/saved-project/prompts/story-generation.md', headers=headers, content='Legacy save {{topic}}')
        assert written.status_code == 200, written.text
        wait(written.json())
        registry = client.post('/v1/prompts/list', headers=headers,json={'project':'saved-project'}).json()['registry']
        assert len(registry['prompts']['story-generation.md']['versions']) == 3
        assert metadata.projects[linked['cloudId']]['revision'] == 3
        bad = client.post('/v1/prompts/edit', headers=headers, json={'project':'saved-project','name':'story-generation.md','expected':None,'content':'blind overwrite'})
        assert bad.status_code == 409
        protected = client.put('/v1/file/projects/saved-project/assets/prompt-registry.json',headers=headers,content='{}')
        assert protected.status_code == 409
        assert service.files.safe_file('projects/saved-project/audio/chunk_001.wav').read_bytes() == originals['audio/chunk_001.wav']
        assert json.loads(service.repository.checkpoint('saved-project'))['video'] == state['video']


def test_flow_provenance_uses_saved_planner_not_a_later_template_edit(tmp_path):
    async def scenario():
        app, _, _ = remote()
        service = await device(tmp_path/'planner', app)
        try:
            _, state, _ = await populate(service)
            service.files.write('projects/saved-project/prompts/visual-generation.md', b'Original visuals {{chunk}}')
            state['visualPlans'] = {'chunk_001':'inflight'}
            service.write('saved-project', '', 'projects/saved-project/project-state.json', json.dumps(state).encode())
            registry = service.context.read_registry('saved-project')
            original = registry['bindings']['visuals_chunk_001:1']['prompts']['visual-generation.md']
            service.context.edit('saved-project', 'visual-generation.md', 'Later visuals {{chunk}}', original)
            state['visualPlans']['chunk_001'] = 'done'
            state['video']['new-shot'] = {'status':'inflight','kind':'image'}
            service.files.write('projects/saved-project/assets/clip-plan_chunk_001.json', b'[{"id":"new-shot","prompt":"Exact previously planned image"}]')
            service.write('saved-project', '', 'projects/saved-project/project-state.json', json.dumps(state).encode())
            registry = service.context.read_registry('saved-project')
            bound = registry['bindings']['new-shot:1']
            assert bound['prompts']['visual-generation.md'] == original
            assert bound['generatedPrompt']['path'] == 'assets/clip-plan_chunk_001.json'
            # Internal stop/re-request can reuse a legacy attempt counter: retain both submissions.
            state['visualPlans']['chunk_001'] = 'pending'
            service.write('saved-project', '', 'projects/saved-project/project-state.json', json.dumps(state).encode())
            state['visualPlans']['chunk_001'] = 'inflight'
            service.write('saved-project', '', 'projects/saved-project/project-state.json', json.dumps(state).encode())
            registry = service.context.read_registry('saved-project')
            assert registry['bindings']['visuals_chunk_001:1']['prompts']['visual-generation.md'] == original
            assert registry['bindings']['visuals_chunk_001:1:2']['prompts']['visual-generation.md'] != original
        finally:
            await service.close()
    asyncio.run(scenario())


def test_blocked_flow_tasks_and_existing_media_survive_cloud_restore(tmp_path):
    async def scenario():
        app, _, _ = remote()
        a, b = await device(tmp_path/'a',app), await device(tmp_path/'b',app)
        try:
            key, state, originals=await populate(a)
            blocked={'status':'blocked','kind':'video','base':'scene_002_shot_001_r3','errorCode':'FLOW_CONTENT_BLOCKED','error':'Flow blocked this generation. Review its provider notice.'}
            state['video']['scene_002_shot_001']=blocked
            a.repository.save_checkpoint('saved-project',json.dumps(state).encode())
            cloud=(await a.cloud.link('saved-project',key))['cloudId']
            await b.cloud.restore(cloud,PASSWORD)
            restored=json.loads(b.repository.checkpoint('saved-project'))
            assert restored['video']['scene_002_shot_001']==blocked
            assert restored['audio']==state['audio']
            assert b.files.safe_file('projects/saved-project/images/scene_001.png').read_bytes()==originals['images/scene_001.png']
        finally:
            await a.close();await b.close()
    asyncio.run(scenario())
