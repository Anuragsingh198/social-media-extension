import asyncio
import json

import pytest

from story_studio.refinements import Refinements, MASTER, classify
from story_studio.storage import ServiceError
from test_cloud import remote, device, populate, PASSWORD


@pytest.mark.parametrize('reason,code,expected',[
    ('Invalid prompt syntax','','format'),('Unsupported prompt format','','format'),
    ('Prompt is too long','','format'),('Prompt rejected','','rejection'),
    ('This result was blocked because it may include a minor in an unsafe context.','','policy'),
    ('Unsupported prompt format; content policy violation','','policy'),
    ('Unknown','FLOW_CONTENT_BLOCKED','policy'),('Insufficient credits','','credits'),
    ('Failed to fetch','','network'),('Generation failed. Try again later','','temporary')])
def test_failure_classification_is_conservative(reason,code,expected):
    assert classify(reason,code)==expected


async def setup(root):
    app,_,_=remote();service=await device(root,app)
    key,state,files=await populate(service)
    item='scene_003_shot_001_part_001'
    state['settings']['promptRefinement']={'autoEnabled':True,'maxAttempts':2,'continueIndependent':True}
    state['video'][item]={'status':'rejected','kind':'video','prompt':'Original visual prompt','error':'Invalid prompt syntax','errorCode':'FLOW_INVALID_PROMPT'}
    repair=Refinements(service);repair.checkpoint('saved-project',state)
    service.files.write('projects/saved-project/assets/clip-plan_chunk_001.json',json.dumps({'clips':[{'id':item,'scene_id':'s','duration':8,'narration':'Exact narration'}]}).encode())
    return service,key,files,item,repair


def test_repair_reservation_resume_and_limit_preserve_media(tmp_path):
    async def scenario():
        service,_,files,item,repair=await setup(tmp_path)
        try:
            first=repair.prepare('saved-project',item)
            assert 'Exact narration' in first['prompt']
            with pytest.raises(ServiceError,match='already have been submitted'):
                repair.prepare('saved-project',item)
            # A saved browser/API response recovers the SAME reserved Claude call.
            raw=json.dumps({'prompt':'Repaired format','explanation':'Removed unsupported parameters'})
            service.files.write('projects/saved-project/assets/refinement_'+first['operation']+'-response.txt',raw.encode())
            draft=repair.prepare('saved-project',item)['ready']
            assert repair.finish('saved-project',item,first['operation'],{})==draft
            applied=repair.apply('saved-project',item,draft['id'])
            assert applied['attempt']==2 and applied['entry']['status']=='pending'
            assert repair.apply('saved-project',item,draft['id'])['attempt']==2
            state=repair.state('saved-project');state['video'][item].update(status='rejected',error='Unsupported syntax',errorCode='FLOW_INVALID_PROMPT')
            repair.checkpoint('saved-project',state)
            second=repair.prepare('saved-project',item)
            repair.finish('saved-project',item,second['operation'],{'prompt':'Another format repair'})
            repair.apply('saved-project',item,repair.load('saved-project')['tasks'][item]['ready']['id'])
            state=repair.state('saved-project');state['video'][item].update(status='rejected',error='Invalid prompt syntax')
            repair.checkpoint('saved-project',state)
            with pytest.raises(ServiceError,match='limit reached'):repair.prepare('saved-project',item)
            task=repair.load('saved-project')['tasks'][item]
            assert len(task['operations'])==2 and len(task['versions'])==2
            registry=service.context.read_registry('saved-project')
            assert registry['bindings']['refine_'+first['operation']]['prompts'][MASTER]==task['versions'][0]['masterVersion']
            for name in ('audio/chunk_001.wav','images/scene_001.png'):
                assert service.files.safe_file('projects/saved-project/'+name).read_bytes()==files[name]
        finally:await service.close()
    asyncio.run(scenario())


def test_policy_history_cannot_be_reclassified_for_repair(tmp_path):
    async def scenario():
        service,_,_,item,repair=await setup(tmp_path)
        try:
            for reason,code in [('Insufficient credits','FLOW_CREDITS'),('Network error','FLOW_SERVICE_ERROR'),('Prompt rejected','')]:
                state=repair.state('saved-project');state['video'][item].update(error=reason,errorCode=code)
                repair.checkpoint('saved-project',state)
                with pytest.raises(ServiceError,match='explicitly diagnosed'):repair.prepare('saved-project',item)
            state=repair.state('saved-project');state['video'][item].update(status='blocked',error='Unsafe minor context',errorCode='FLOW_CONTENT_BLOCKED')
            repair.checkpoint('saved-project',state)
            with pytest.raises(ServiceError,match='Safety-blocked'):repair.prepare('saved-project',item)
            state['video'][item].update(status='rejected',error='Invalid prompt syntax',errorCode='FLOW_INVALID_PROMPT')
            repair.checkpoint('saved-project',state)
            with pytest.raises(ServiceError,match='Safety-blocked'):repair.edit('saved-project',item,'Changed prompt')
            assert not repair.load('saved-project')['tasks'][item]['operations']
        finally:await service.close()
    asyncio.run(scenario())


def test_journal_and_prompt_versions_restore_on_another_device(tmp_path):
    async def scenario():
        service,key,files,item,repair=await setup(tmp_path/'a')
        app=service.cloud.transport.http._transport.app
        other=await device(tmp_path/'b',app)
        try:
            reserved=repair.prepare('saved-project',item)
            result=repair.finish('saved-project',item,reserved['operation'],{'prompt':None,'explanation':'Manual review required'})
            assert result['prompt'] is None
            with pytest.raises(ServiceError,match='manual review'):repair.prepare('saved-project',item)
            original=repair.load('saved-project')
            linked=await service.cloud.link('saved-project',key)
            await other.cloud.restore(linked['cloudId'],PASSWORD)
            restored=Refinements(other)
            assert restored.load('saved-project')==original
            with pytest.raises(ServiceError,match='manual review'):restored.prepare('saved-project',item)
            for name in ('audio/chunk_001.wav','images/scene_001.png'):
                assert other.files.safe_file('projects/saved-project/'+name).read_bytes()==files[name]
        finally:await service.close();await other.close()
    asyncio.run(scenario())


def test_regeneration_retains_old_receipt_and_file_and_rejects_replay(tmp_path):
    async def scenario():
        service,_,files,_,repair=await setup(tmp_path)
        try:
            item='scene_001_shot_001'
            repair.regenerate('saved-project',item,'images/scene_001.png')
            assert repair.state('saved-project')['video'][item]['status']=='pending'
            assert repair.load('saved-project')['tasks'][item]['events'][0]['file']=='images/scene_001.png'
            assert service.files.safe_file('projects/saved-project/images/scene_001.png').read_bytes()==files['images/scene_001.png']
            with pytest.raises(ServiceError,match='Reload'):repair.regenerate('saved-project',item,'images/scene_001.png')
        finally:await service.close()
    asyncio.run(scenario())


def test_http_repair_actions_require_project_access_and_preserve_journal(tmp_path):
    from fastapi.testclient import TestClient
    from story_studio.api import create_app
    app=create_app(tmp_path/'http')
    service=app.state.service
    with TestClient(app) as client:
        key,state,_=client.portal.call(populate,service)
        item='scene_002_shot_001'
        state['video'][item].update(status='blocked',kind='video',error='Unsafe context',errorCode='FLOW_CONTENT_BLOCKED')
        service.repository.save_checkpoint('saved-project',json.dumps(state).encode())
        token={'X-Flow-Token':service.token}
        assert client.post('/v1/refinement/list',headers=token,json={'project':'saved-project'}).status_code==403
        headers={**token,'X-Project-Session':service.access.issue('saved-project',key)['session']}
        for action,extra in [('request',{}),('prepare',{}),('edit',{'prompt':'New visual'}),('apply',{'version':'fake'})]:
            result=client.post('/v1/refinement/'+action,headers=headers,json={'project':'saved-project','item':item,**extra})
            assert result.status_code==409,result.text
        assert client.put('/v1/file/projects/saved-project/assets/scene-refinements.json',headers=headers,content='{}').status_code==409
        result=client.post('/v1/refinement/list',headers=headers,json={'project':'saved-project'})
        assert result.status_code==200 and result.json()['history']['tasks'][item]['safetyBlocked']
        config={'autoEnabled':True,'maxAttempts':3,'continueIndependent':True}
        assert client.post('/v1/refinement/configure',headers=headers,json={'project':'saved-project','config':config}).status_code==200
        config['maxAttempts']=8
        assert client.post('/v1/refinement/configure',headers=headers,json={'project':'saved-project','config':config}).status_code==400
        assert json.loads(service.repository.checkpoint('saved-project'))['audio']==state['audio']
