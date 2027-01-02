import json
import time

from fastapi.testclient import TestClient

from story_studio.api import create_app


def setup(tmp_path):
    app = create_app(tmp_path / 'data')
    service = app.state.service
    # Initial fixture files are populated before the lifespan imports the catalog.
    service.files.initialize()
    state = {'version': 1, 'id': 'story', 'title': 'Existing', 'topic': 'A story', 'status': 'paused',
        'settings': {'ratio': '16:9'}, 'logs': [], 'operations': {'story': 'done', 'scenes': 'done'},
        'audio': {'chunk_001': {'status': 'done', 'file': 'audio/saved.wav', 'duration': 4}},
        'video': {'scene_001_shot_001': {'status': 'done', 'file': 'images/saved.png', 'kind': 'image', 'displayDuration': 4}}}
    for name, data in {'project-state.json': json.dumps(state).encode(), 'audio/saved.wav': b'original-audio',
        'images/saved.png': b'original-image', 'assets/assembly.json': b'{"audio":["audio/saved.wav"],"segments":[{"file":"images/saved.png","type":"image","duration":4}]}'} .items():
        service.files.write('projects/story/'+name, data)
    return app, service, state


def headers(service, session=None, lease=None):
    return {'X-Flow-Token': service.token, **({'X-Project-Session': session} if session else {}), **({'X-Project-Lease': lease} if lease else {})}


def post(client, service, action, **data):
    return client.post('/v1/workflow/'+action, headers=headers(service), json={'project': 'story', **data})


def tick(client, service):
    client.portal.call(service.workflows.tick)


def start_claim(client, service, executor='profile-a'):
    assert post(client, service, 'start', executor=executor).status_code == 200
    tick(client, service)
    response = post(client, service, 'claim', executor=executor)
    assert response.status_code == 200
    return response.json()


def test_backend_retains_run_without_panel_and_claim_is_not_replayed(tmp_path):
    app, service, original = setup(tmp_path)
    with TestClient(app) as client:
        delivery = start_claim(client, service)
        command = delivery['command']
        assert command['stage']['kind'] == 'story'
        assert post(client, service, 'claim', executor='profile-a').json()['command'] is None
        assert post(client, service, 'claim', executor='profile-b').status_code == 409
        assert post(client, service, 'heartbeat', executor='profile-a', command=command['id']).json()['status'] == 'running'
        response = post(client, service, 'complete', executor='profile-a', command=command['id'], ok=True, result={})
        assert response.status_code == 200
        # Completion is idempotent even after the next command is queued.
        tick(client, service)
        assert post(client, service, 'complete', executor='profile-a', command=command['id'], ok=True, result={}).status_code == 200
        next_command = post(client, service, 'claim', executor='profile-a').json()['command']
        assert next_command['stage']['kind'] == 'scenes'
        assert service.files.safe_file('projects/story/audio/saved.wav').read_bytes() == b'original-audio'
        assert service.workflows.state('story')['video'] == original['video']


def test_force_handoff_fences_old_callbacks_checkpoints_and_receipts(tmp_path):
    app, service, original = setup(tmp_path)
    with TestClient(app) as client:
        first = start_claim(client, service)
        assert post(client, service, 'start', executor='profile-b').status_code == 409
        assert post(client, service, 'handoff').json()['status'] == 'handing-off'
        assert post(client, service, 'handoff', force=True).status_code == 400
        assert post(client, service, 'handoff', force=True, confirm='story').json()['status'] == 'paused'
        assert not service.access.active('story')
        second = start_claim(client, service, 'profile-b')
        assert first['lease'] != second['lease']
        stale = client.put('/v1/file/projects/story/project-state.json', headers=headers(service, lease=first['lease']), content=json.dumps(original))
        assert stale.status_code == 409
        stale = post(client, service, 'complete', executor='profile-a', command=first['command']['id'], ok=True, result={})
        assert stale.status_code == 409
        stale = client.post('/v1/workflow/validate', headers=headers(service, lease=second['lease']), json={'project': 'story', 'command': first['command']['id']})
        assert stale.status_code == 409
        assert service.workflows.state('story')['audio'] == original['audio']


def test_browser_loss_pauses_without_erasing_completed_or_uncertain_assets(tmp_path):
    app, service, original = setup(tmp_path)
    with TestClient(app) as client:
        first = start_claim(client, service)
        state = service.workflows.state('story')
        state['video']['in_progress'] = {'status': 'inflight', 'base': 'in_progress'}
        service.write('story', first['lease'], 'projects/story/project-state.json', json.dumps(state).encode())
        run = service.workflows.get('story')
        command = service.workflows.command(run['command'])
        command['heartbeat'] = time.time()-100
        service.workflows.save(run, command)
        tick(client, service)
        assert post(client, service, 'status').json()['status'] == 'paused'
        assert service.workflows.command(command['id'])['status'] == 'uncertain'
        state = service.workflows.state('story')
        assert state['video']['in_progress']['status'] == 'inflight'
        assert state['audio'] == original['audio']
        second = start_claim(client, service, 'profile-b')
        assert second['command']['id'] != first['command']['id']


def test_restart_recovers_durable_run_and_never_replays_claimed_command(tmp_path):
    app, service, original = setup(tmp_path)
    with TestClient(app) as client:
        first = start_claim(client, service)
        root = service.files.root
    app = create_app(root)
    service = app.state.service
    with TestClient(app) as client:
        assert post(client, service, 'status').json()['status'] == 'paused'
        assert service.workflows.command(first['command']['id'])['status'] == 'uncertain'
        assert not service.workflows.contexts
        assert service.workflows.state('story')['video'] == original['video']
        assert post(client, service, 'claim', executor='profile-a').status_code == 409
        assert start_claim(client, service, 'profile-b')['command']['stage']['kind'] == 'story'


def test_stop_saves_checkpoint_and_releases_unclaimed_run(tmp_path):
    app, service, original = setup(tmp_path)
    with TestClient(app) as client:
        post(client, service, 'start', executor='profile-a')
        assert post(client, service, 'stop').json()['status'] == 'stopped'
        assert not service.access.active('story')
        saved = service.workflows.state('story')
        assert saved['status'] == 'stopped' and saved['video'] == original['video']
        assert post(client, service, 'start', executor='profile-b').status_code == 200


def test_stop_interrupt_signal_waits_for_receipt_then_preserves_finished_asset(tmp_path):
    app, service, original = setup(tmp_path)
    with TestClient(app) as client:
        first = start_claim(client, service)
        post(client, service, 'stop')
        assert post(client, service, 'heartbeat', executor='profile-a', command=first['command']['id']).json()['status'] == 'stopping'
        state = service.workflows.state('story')
        state['video']['new'] = {'status': 'done', 'file': 'images/new.png'}
        service.write('story', first['lease'], 'projects/story/images/new.png', b'finished-before-stop')
        service.write('story', first['lease'], 'projects/story/project-state.json', json.dumps(state).encode())
        assert post(client, service, 'complete', executor='profile-a', command=first['command']['id'], ok=True, result={}).json()['status'] == 'stopped'
        assert service.workflows.state('story')['video']['new']['status'] == 'done'
        assert not service.access.active('story')


def test_error_keeps_checkpoints_and_requires_explicit_resume(tmp_path):
    app, service, original = setup(tmp_path)
    with TestClient(app) as client:
        first = start_claim(client, service)
        result = post(client, service, 'complete', executor='profile-a', command=first['command']['id'], ok=False, error='Flow submission uncertain').json()
        assert result['status'] == 'needs-attention'
        assert result['error'] == 'Flow submission uncertain'
        tick(client, service)
        assert not service.workflows.contexts
        assert service.workflows.state('story')['audio'] == original['audio']


def test_scheduler_builds_dynamic_chunk_sequence_then_renders_without_browser(tmp_path):
    app, service, original = setup(tmp_path)
    rendered = []
    async def render(project, spec, job):
        rendered.append(spec)
        service.files.write('projects/story/output/final.mp4', b'new-final')
        job['progress'] = 100
        return {'file': 'output/final.mp4'}
    service.media.render = render
    with TestClient(app) as client:
        post(client, service, 'start', executor='profile-a')
        stages = []
        while True:
            tick(client, service)
            run = service.workflows.get('story')
            if run['cursor'] == len(run['queue']):
                break
            delivery = post(client, service, 'claim', executor='profile-a').json()
            command = delivery['command']
            stages.append(command['stage'])
            result = {'chunks': ['chunk_001', 'chunk_002']} if command['stage']['kind'] == 'scenes' else {}
            assert post(client, service, 'complete', executor='profile-a', command=command['id'], ok=True, result=result).status_code == 200
        assert [s['kind'] for s in stages] == ['story', 'scenes', 'audio', 'audio', 'timeline', 'visuals', 'visuals', 'assembly']
        for _ in range(4):
            tick(client, service)
        assert rendered and rendered[0]['audio'] == ['audio/saved.wav']
        assert post(client, service, 'status').json()['status'] == 'complete'
        assert service.workflows.state('story')['render']['status'] == 'complete'
        assert service.files.safe_file('projects/story/images/saved.png').read_bytes() == b'original-image'


def test_workflow_requires_project_unlock_and_secrets_are_not_persisted(tmp_path):
    app, service, _ = setup(tmp_path)
    with TestClient(app) as client:
        session = client.post('/v1/access/protect', headers=headers(service), json={'id': 'story', 'password': 'a-secure-existing-password'}).json()['session']
        assert post(client, service, 'status').status_code == 403
        h = headers(service, session=session)
        assert client.post('/v1/workflow/start', headers=h, json={'project': 'story', 'executor': 'profile-a'}).status_code == 200
        tick(client, service)
        delivery = client.post('/v1/workflow/claim', headers=h, json={'project': 'story', 'executor': 'profile-a'}).json()
        for table in ['workflow_runs', 'workflow_commands']:
            rows = service.repository.connection.execute('SELECT details FROM '+table).fetchall()
            assert all(session not in row[0] and delivery['lease'] not in row[0] and 'a-secure-existing-password' not in row[0] for row in rows)
        assert client.post('/v1/workflow/status', headers=h, json={'project': 'story'}).status_code == 200


def test_native_provider_jobs_are_idempotent_and_store_small_receipts(tmp_path, monkeypatch):
    import httpx
    monkeypatch.setenv('ANTHROPIC_API_KEY', 'synthetic-key')
    monkeypatch.setenv('ANTHROPIC_MODEL', 'synthetic-model')
    app, service, _ = setup(tmp_path)
    calls = []
    with TestClient(app) as client:
        first = start_claim(client, service)
        async def provider(*args, **kwargs):
            calls.append(kwargs['json'])
            return httpx.Response(200, json={'content': [{'type': 'text', 'text': 'Saved story result'}]})
        service.http.post = provider
        data = {'project': 'story', 'command': first['command']['id'], 'operation': 'one-call',
            'route': 'claude', 'data': {'project': 'story', 'task': 'story', 'prompt': 'Make a story'}}
        h = headers(service, lease=first['lease'])
        for _ in range(2):
            assert client.post('/v1/workflow/provider-start', headers=h, json=data).status_code == 200
        for _ in range(20):
            result = client.post('/v1/workflow/provider-status', headers=h, json=data).json()
            if result['status'] == 'provider-complete':
                break
            time.sleep(.01)
        assert result['result'] == {'text': 'Saved story result'}
        assert len(calls) == 1
        assert service.files.safe_file('projects/story/assets/story-response.txt').read_text() == 'Saved story result'
        assert client.post('/v1/workflow/provider-start', headers=h, json={**data, 'data': {**data['data'], 'prompt': 'Changed'}}).status_code == 409


def test_scheduler_extends_owner_session_without_panel_keepalive(tmp_path):
    app, service, _ = setup(tmp_path)
    with TestClient(app) as client:
        session = client.post('/v1/access/protect', headers=headers(service), json={'id': 'story', 'password': 'a-secure-existing-password'}).json()['session']
        assert client.post('/v1/workflow/start', headers=headers(service, session), json={'project': 'story', 'executor': 'profile-a'}).status_code == 200
        service.access.sessions[session]['expires'] = time.time()*1000+1000
        tick(client, service)
        assert service.access.sessions[session]['expires'] > time.time()*1000+11*3600000


def test_stop_preserves_output_of_an_already_accepted_native_speech_request(tmp_path, monkeypatch):
    import asyncio
    import base64
    import httpx
    monkeypatch.setenv('ELEVENLABS_API_KEY', 'synthetic-key')
    app, service, _ = setup(tmp_path)
    with TestClient(app) as client:
        async def make_gate():
            return asyncio.Event()
        gate = client.portal.call(make_gate)
        async def provider(*args, **kwargs):
            await gate.wait()
            return httpx.Response(200, json={'audio_base64': base64.b64encode(b'generated-audio').decode()})
        service.http.post = provider
        first = start_claim(client, service)
        data = {'project': 'story', 'command': first['command']['id'], 'operation': 'accepted-speech', 'route': 'tts',
            'data': {'project': 'story', 'voiceId': 'voice1', 'chunkId': 'chunk_002', 'text': 'An accepted chunk'}}
        try:
            assert client.post('/v1/workflow/provider-start', headers=headers(service, lease=first['lease']), json=data).status_code == 200
            post(client, service, 'stop')
            result = post(client, service, 'complete', executor='profile-a', command=first['command']['id'], ok=False, error='Stopped').json()
            assert result['active'] and result['status'] == 'stopping'
            assert service.access.active('story')
        finally:
            client.portal.call(gate.set)
        for _ in range(100):
            if not post(client, service, 'status').json()['active']:
                break
            time.sleep(.005)
        assert post(client, service, 'status').json()['status'] == 'stopped'
        assert service.files.safe_file('projects/story/audio/chunk_002.mp3').read_bytes() == b'generated-audio'
        assert not service.access.active('story')


def test_two_unlocked_profiles_can_handoff_without_sharing_session_tokens(tmp_path):
    app, service, _ = setup(tmp_path)
    with TestClient(app) as client:
        password = 'a-secure-existing-password'
        session_a = client.post('/v1/access/protect', headers=headers(service), json={'id': 'story', 'password': password}).json()['session']
        session_b = client.post('/v1/access/unlock', headers=headers(service), json={'id': 'story', 'password': password}).json()['session']
        assert session_a != session_b
        def action(session, name, **data):
            return client.post('/v1/workflow/'+name, headers=headers(service, session), json={'project': 'story', **data})
        assert action(session_a, 'start', executor='profile-a').status_code == 200
        tick(client, service)
        first = action(session_a, 'claim', executor='profile-a').json()
        assert action(session_b, 'status').json()['active']
        assert action(session_b, 'start', executor='profile-b').status_code == 409
        action(session_b, 'handoff')
        assert action(session_a, 'heartbeat', executor='profile-a', command=first['command']['id']).json()['status'] == 'handing-off'
        assert action(session_a, 'complete', executor='profile-a', command=first['command']['id'], ok=True, result={}).json()['status'] == 'paused'
        assert action(session_b, 'start', executor='profile-b').status_code == 200
        tick(client, service)
        second = action(session_b, 'claim', executor='profile-b').json()
        assert second['lease'] != first['lease']
        assert client.put('/v1/file/projects/story/images/stale.png', headers=headers(service, session_a, first['lease']), content=b'stale').status_code == 409
