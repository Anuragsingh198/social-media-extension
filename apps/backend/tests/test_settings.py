import json
import time

import httpx
from fastapi.testclient import TestClient
from story_studio.api import create_app
from story_studio.cloud.client import CloudSync
from story_studio.cloud.transport import CloudTransport
from test_cloud import remote,populate,TOKEN_A


def test_cloud_preference_edits_preserve_media_progress_and_reject_stale_or_locked_changes(tmp_path):
    cloud,_,_=remote();app=create_app(tmp_path/'device');service=app.state.service
    service.cloud=CloudSync(service,CloudTransport('https://cloud.example',TOKEN_A,httpx.AsyncClient(transport=httpx.ASGITransport(app=cloud))))
    with TestClient(app) as client:
        key,state,files=client.portal.call(populate,service)
        client.portal.call(service.cloud.link,'saved-project',key)
        session=service.access.issue('saved-project',key)['session']
        headers={'X-Flow-Token':service.token,'X-Project-Session':session}
        def post(action,**data):return client.post('/v1/settings/'+action,headers=headers,json={'project':'saved-project',**data})
        loaded=post('load');assert loaded.status_code==200,loaded.text
        original=loaded.json()
        assert 'voiceId' in original['locks'] and 'ratio' in original['locks']
        unauthorized=client.post('/v1/settings/load',headers={'X-Flow-Token':service.token},json={'project':'saved-project'})
        assert unauthorized.status_code==403
        for changes in ({'ratio':'9:16'},{'voiceId':'new-voice'}):
            assert post('save',expected=original['expected'],changes=changes,cloudRequired=True).status_code==409
        for changes in ({'audio':{}},{'videoLength':{'targetSeconds':120}},{'retryChecks':10}):
            assert post('save',expected=original['expected'],changes=changes).status_code==400
        response=post('save',expected=original['expected'],changes={'retryChecks':3},cloudRequired=True)
        assert response.status_code==200,response.text
        assert response.json()['cloudJob']
        for _ in range(200):
            job=client.get('/v1/cloud/jobs/'+response.json()['cloudJob'],headers=headers).json()
            if job['status']!='running':break
            time.sleep(.005)
        assert job['status']=='complete',job
        saved=json.loads(service.repository.checkpoint('saved-project'))
        assert saved['settings']['retryChecks']==3
        for field in ('audio','video','operations','attempts','render','status','custom'):
            assert saved.get(field)==state.get(field)
        for name in ('audio/chunk_001.wav','images/scene_001.png'):
            assert service.files.safe_file('projects/saved-project/'+name).read_bytes()==files[name]
        context=client.portal.call(service.cloud.load_context,'saved-project',key)
        assert context['source']=='mongodb' and context['context']['state']['settings']['retryChecks']==3
        assert post('save',expected=original['expected'],changes={'retryChecks':2}).status_code==409
        current=post('load').json();lease=service.access.acquire('saved-project','another-profile')
        assert post('save',expected=current['expected'],changes={'retryChecks':2}).status_code==409
        service.access.release('saved-project',lease)
