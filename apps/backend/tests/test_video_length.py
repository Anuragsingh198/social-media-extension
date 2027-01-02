import asyncio
import json

import pytest

from story_studio.cloud.context import decode
from story_studio.storage import ServiceError
from story_studio.video_length import validate_creation_length
from test_cloud import device, remote, PASSWORD


@pytest.mark.parametrize('preset,seconds', [('short',(60,60,60)),('medium',(300,300,300)),('long',(600,900,750)),('custom',(450,450,450))])
def test_length_validation_and_creation_only_rule(preset,seconds):
    value = dict(zip(('minSeconds','maxSeconds','targetSeconds'), seconds), version=1,preset=preset)
    validate_creation_length(None, {'videoLength':value})
    validate_creation_length({'videoLength':value}, {'videoLength':value})
    with pytest.raises(ServiceError, match='only be selected'):
        validate_creation_length({'audio':{'completed':True}}, {'videoLength':value})
    with pytest.raises(ServiceError, match='only be selected'):
        validate_creation_length({'videoLength':value}, {})
    validate_creation_length({'audio':{'completed':True}}, {'audio':{'completed':True}})
    with pytest.raises(ServiceError):
        validate_creation_length(None, {'videoLength':{**value,'targetSeconds':-1}})


def test_new_project_length_and_generation_provenance_survive_mongo_restore(tmp_path):
    async def scenario():
        app, _, _ = remote()
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            created = await a.access.create('new-short', PASSWORD)
            key = a.access.sessions[created['session']]['key']
            target = {'version':1,'preset':'short','minSeconds':60,'maxSeconds':60,'targetSeconds':60}
            state = {'id':'new-short','version':1,'title':'Short','topic':'A story','videoLength':target,
                'settings':{'ratio':'9:16'},'operations':{'story':'pending'},'audio':{},'video':{},'logs':[]}
            a.write('new-short','','projects/new-short/project-state.json',json.dumps(state).encode())
            state['operations']['story'] = 'inflight'
            a.write('new-short','','projects/new-short/project-state.json',json.dumps(state).encode())
            changed = {**state,'videoLength':{**target,'preset':'medium'}}
            with pytest.raises(ServiceError,match='only be selected'):
                a.write('new-short','','projects/new-short/project-state.json',json.dumps(changed).encode())
            saved = await a.cloud.link('new-short',key)
            cloud = await a.cloud.transport.json('GET','/projects/'+saved['cloudId'])
            context = await decode(a.cloud.codec,key,saved['cloudId'],cloud['snapshot']['context'])
            assert context['state']['videoLength'] == target
            assert context['prompts']['bindings']['story:1']['videoLength'] == target
            await b.cloud.restore(saved['cloudId'],PASSWORD)
            assert json.loads(b.repository.checkpoint('new-short'))['videoLength'] == target
        finally:
            await a.close(); await b.close()
    asyncio.run(scenario())
