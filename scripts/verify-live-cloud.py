"""Verify only a generated synthetic project, then remove its own cloud objects.

Never reads or uploads youtube-automation/. Requires explicitly configured direct-mode credentials.
"""
import asyncio
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'apps/backend/src'))
from dotenv import load_dotenv
load_dotenv(ROOT/'.env', override=False)
from story_studio.service import CompanionService
from story_studio.storage import ServiceError


async def main():
    if os.getenv('FLOW_CLOUD_MODE', 'direct').lower() != 'direct':
        raise ServiceError('This verification requires direct mode and configured MongoDB/R2 credentials.')
    project = 'cloud-check-'+uuid.uuid4().hex
    password = secrets.token_urlsafe(32)
    title = 'Story Studio synthetic cloud check'
    result = {'existing_projects_uploaded': 0, 'test_objects_removed': False}
    with tempfile.TemporaryDirectory(prefix='story-studio-cloud-check-') as temporary:
        a, b = CompanionService(Path(temporary)/'first'), CompanionService(Path(temporary)/'second')
        a.initialize(); b.initialize()
        try:
            issued = await a.access.create(project, password)
            key = a.access.sessions[issued['session']]['key']
            state = {'version': 1, 'id': project, 'title': title, 'topic': 'Synthetic verification only',
                'settings': {'ratio': '16:9', 'visualMode': 'image'}, 'status': 'paused', 'logs': [],
                'operations': {'story': 'done', 'scenes': 'done'},
                'audio': {'chunk_001': {'status': 'done', 'file': 'audio/check.wav', 'duration': 1}},
                'video': {'scene_001_shot_001': {'status': 'done', 'kind': 'image', 'file': 'images/check.png', 'displayDuration': 1},
                    'scene_002_shot_001': {'status': 'inflight', 'base': 'scene_002_shot_001_r2'}},
                'attempts': {'scene_002_shot_001': 2}}
            values = {'project-state.json': json.dumps(state).encode(), 'story.md': b'# Story\n\nSynthetic verification only.',
                'audio/check.wav': b'synthetic-audio-retention-check', 'images/check.png': b'synthetic-image-retention-check'}
            for name, value in values.items():
                a.files.write('projects/'+project+'/'+name, value)
            a.repository.refresh(project)
            saved = await a.cloud.link(project, key)
            first = a.context.read_registry(project)['prompts']['story-generation.md']['active']
            version = a.context.edit(project, 'story-generation.md', 'Synthetic story prompt {{topic}}', first)
            saved = await a.cloud.sync(project, key)
            await b.cloud.restore(saved['cloudId'], password)
            restored = json.loads(b.repository.checkpoint(project))
            if restored['audio'] != state['audio'] or restored['video'] != state['video'] or restored['attempts'] != state['attempts']:
                raise ServiceError('Synthetic restored workflow metadata did not match.')
            for name in ('audio/check.wav', 'images/check.png', 'story.md'):
                if b.files.safe_file('projects/'+project+'/'+name).read_bytes() != values[name]:
                    raise ServiceError('Synthetic restored media bytes did not match.')
            unlocked = await b.access.unlock(project, password)
            bkey = b.access.sessions[unlocked['session']]['key']
            context = await b.cloud.load_context(project, bkey)
            if context['source'] != 'mongodb' or context['context']['prompts']['prompts']['story-generation.md']['active'] != version['id']:
                raise ServiceError('Synthetic MongoDB context/prompt history did not match.')
            result.update(live_metadata='verified', live_storage='verified', encrypted_restore='verified',
                mongodb_context='verified', prompt_versions='verified')
        finally:
            link = a.cloud.linked(project)
            transport = a.cloud.transport
            if link and getattr(transport, 'ready', False):
                collection = transport.metadata.collection
                query = {'_id': link['cloud_id'], 'owner': transport.workspace, 'local_id': project, 'title': title}
                record = await collection.find_one(query)
                if record:
                    # Deletes are restricted to this invocation's generated project ID and title.
                    for checksum in record['objects']:
                        await asyncio.to_thread(transport.objects.client.delete_object, Bucket=transport.objects.bucket,
                            Key='projects/'+link['cloud_id']+'/'+checksum)
                    removed = await collection.delete_one(query)
                    result['test_objects_removed'] = removed.deleted_count == 1
            await a.close(); await b.close()
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except Exception as error:
        # Do not print upstream exceptions, connection URIs, API keys or test passwords.
        print(json.dumps({'verification': 'failed', 'error_type': type(error).__name__, 'existing_projects_uploaded': 0}))
        sys.exit(1)
