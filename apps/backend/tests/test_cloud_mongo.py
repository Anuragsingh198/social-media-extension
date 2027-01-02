"""Opt-in real MongoDB tests against a dedicated disposable database only."""
import asyncio
import os
from pathlib import Path
import sys
import uuid

import httpx
import pytest

from story_studio.cloud.client import CloudSync
from story_studio.cloud.coordinator import create_cloud_app
from story_studio.cloud.providers import MongoMetadata
from story_studio.cloud.transport import CloudTransport
from story_studio.storage import ServiceError

sys.path.insert(0, str(Path(__file__).parent))
from helpers.cloud_memory import MemoryObjects
from test_cloud import TOKEN_A, PASSWORD, device, populate
import hashlib

pytestmark = pytest.mark.skipif(not os.getenv('STORY_TEST_MONGODB_URI'), reason='Set STORY_TEST_MONGODB_URI to an isolated test MongoDB instance.')


def test_real_mongo_atomic_leases_revisions_and_verified_restore(tmp_path):
    async def scenario():
        database = 'story_studio_test_'+uuid.uuid4().hex
        metadata = MongoMetadata(os.environ['STORY_TEST_MONGODB_URI'], database, 1024*1024)
        objects = MemoryObjects()
        await metadata.initialize()
        app = create_cloud_app(metadata, objects, {hashlib.sha256(TOKEN_A.encode()).hexdigest(): 'account-a'})
        a, b = await device(tmp_path/'a', app), await device(tmp_path/'b', app)
        try:
            key, state, _ = await populate(a)
            result = await a.cloud.link('saved-project', key)
            cloud = result['cloudId']
            assert result['revision'] == 1
            await b.cloud.restore(cloud, PASSWORD)
            outcomes = await asyncio.gather(a.cloud.acquire('saved-project'), b.cloud.acquire('saved-project'), return_exceptions=True)
            assert sum(isinstance(result, ServiceError) for result in outcomes) == 1
            winner, loser = (a,b) if not isinstance(outcomes[0], Exception) else (b,a)
            await winner.cloud.release('saved-project')
            await loser.cloud.acquire('saved-project')
            await loser.cloud.release('saved-project')
            before = objects.uploads
            assert (await a.cloud.sync('saved-project', key))['revision'] == 1
            assert objects.uploads == before
            restored = b.cloud.service.repository.checkpoint('saved-project')
            import json
            assert json.loads(restored)['audio'] == state['audio']
            # Every remote object is ready and the stored byte budget matches physical data.
            record = await metadata.get('account-a', cloud)
            assert record['stored_bytes'] == sum(len(data) for data in objects.data.values())
            assert all(value['ready'] for value in record['objects'].values())
            with pytest.raises(ServiceError):
                await metadata.get('another-account', cloud)
        finally:
            await a.close(); await b.close()
            await metadata.client.drop_database(database)
            await metadata.close()
    asyncio.run(scenario())


def test_real_mongo_idempotent_acquire_and_epoch_after_expiry():
    async def scenario():
        from datetime import datetime, timezone
        database = 'story_studio_test_'+uuid.uuid4().hex
        store = MongoMetadata(os.environ['STORY_TEST_MONGODB_URI'], database, 1024*1024)
        await store.initialize()
        project, request = str(uuid.uuid4()), str(uuid.uuid4())
        try:
            await store.create('owner', project, 'saved', 'Saved', 'abcdefghijklmnop')
            first = await store.acquire('owner', project, 'device', request, 0)
            retry = await store.acquire('owner', project, 'device', request, 0)
            assert retry['epoch'] == first['epoch']
            await store.collection.update_one({'_id': project}, {'$set': {'lease.expires': datetime(1970,1,1,tzinfo=timezone.utc)}})
            next_run = await store.acquire('owner', project, 'device', request, 0)
            assert next_run['epoch'] > first['epoch']
            with pytest.raises(ServiceError):
                await store.renew('owner', project, request, first['epoch'])
        finally:
            await store.client.drop_database(database)
            await store.close()
    asyncio.run(scenario())
