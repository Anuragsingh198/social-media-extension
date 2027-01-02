import asyncio
import json
import pytest

from fastapi.testclient import TestClient
from story_studio.api import create_app
from story_studio.storage_browser import StorageBrowser, redact
from story_studio.storage import ServiceError
from test_cloud import remote, device, populate


def test_redaction_removes_nested_credentials():
    assert redact({'title':'Keep','password':'hidden','settings':{'apiKey':'hidden','voiceId':'voice'},'tasks':[{'token':'hidden','status':'done'}]}) == {'title':'Keep','settings':{'voiceId':'voice'},'tasks':[{'status':'done'}]}


def test_inspection_and_cloud_download_do_not_change_project(tmp_path):
    async def scenario():
        app, _, _ = remote()
        service = await device(tmp_path/'data', app)
        try:
            key, state, _ = await populate(service)
            await service.cloud.link('saved-project', key)
            original = service.repository.checkpoint('saved-project')
            browser = StorageBrowser(service)
            result = await browser.inspect('saved-project', key, 'cloud')
            audio = next(row for row in result['files'] if row['path']=='audio/chunk_001.wav')
            assert audio['sync']=='synced' and audio['tasks'][0]['id']=='chunk_001'
            assert audio['objectKeys'][0].startswith('projects/')
            assert await browser.cloud_file('saved-project', key, audio['path'],result['revision']) == b'existing-audio-bytes'
            with pytest.raises(ServiceError,match='revision changed'):
                await browser.cloud_file('saved-project',key,audio['path'],result['revision']+1)
            assert service.repository.checkpoint('saved-project') == original
            assert 'verifier' not in json.dumps(result) and 'password' not in json.dumps(result)
        finally:
            await service.close()
    asyncio.run(scenario())


def test_bulk_sync_reports_busy_projects_without_resetting_assets(tmp_path):
    async def scenario():
        app, _, _ = remote()
        service = await device(tmp_path/'data', app)
        try:
            key, state, _ = await populate(service)
            service.access.acquire('saved-project','existing execution')
            job = service.cloud.start_bulk([('saved-project',key)])
            await asyncio.gather(*(task for task,_ in list(service.cloud.tasks.values())))
            result = service.cloud.store.job(job['id'])
            assert result['status']=='complete' and result['partial']
            assert result['results'][0]['status']=='failed'
            assert service.workflows.state('saved-project')['audio']==state['audio']
        finally:
            await service.close()
    asyncio.run(scenario())


def test_storage_routes_require_project_unlock(tmp_path):
    app = create_app(tmp_path/'data')
    with TestClient(app) as client:
        service = app.state.service
        key, _, _ = client.portal.call(populate, service)
        headers={'X-Flow-Token': service.token}
        assert client.post('/v1/storage/inspect',headers=headers,json={'project':'saved-project','location':'local'}).status_code==403
        session=service.access.issue('saved-project',key)['session']
        headers['X-Project-Session']=session
        response=client.post('/v1/storage/inspect',headers=headers,json={'project':'saved-project','location':'local'})
        assert response.status_code==200 and response.json()['files']
        assert client.post('/v1/storage/sync-all',headers=headers,json={'projects':[{'id':'saved-project','session':'wrong'}]}).status_code==403


def test_bulk_sync_publishes_each_unlocked_project_and_keeps_keys_out_of_job_history(tmp_path):
    async def scenario():
        app, _, _ = remote()
        service = await device(tmp_path/'data', app)
        try:
            key, _, _ = await populate(service)
            second_key, _, _ = await populate(service, 'second-project')
            job = service.cloud.start_bulk([('saved-project',key),('second-project',second_key)])
            await asyncio.gather(*(task for task,_ in list(service.cloud.tasks.values())))
            result = service.cloud.store.job(job['id'])
            assert result['status']=='complete' and not result['partial']
            assert [entry['revision'] for entry in result['results']]==[1,1]
            assert 'session' not in json.dumps(result) and 'password' not in json.dumps(result)
        finally:
            await service.close()
    asyncio.run(scenario())


def test_local_inspection_is_available_when_cloud_is_offline(tmp_path):
    async def scenario():
        app, _, _ = remote()
        service = await device(tmp_path/'data', app)
        try:
            key, _, _ = await populate(service)
            await service.cloud.link('saved-project',key)
            async def offline(*args,**kwargs):
                raise ServiceError('Cloud unavailable',503)
            service.cloud.transport.json=offline
            result=await StorageBrowser(service).inspect('saved-project',key,'local')
            assert result['files'] and result['cloudError']=='Cloud unavailable'
            assert all(row['cloud'] is None for row in result['files'])
        finally:
            await service.close()
    asyncio.run(scenario())
