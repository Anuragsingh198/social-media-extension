"""Replaceable MongoDB metadata and private S3-compatible object adapters."""
import asyncio
from datetime import datetime, timezone
import os

from ..storage import ServiceError
from .contracts import MAX_OBJECTS, canonical, sha

EPOCH_ZERO = datetime(1970, 1, 1, tzinfo=timezone.utc)


def mongo_uri_with_escaped_credentials(uri):
    """Escape URI userinfo with stdlib quoting, without rewriting the user's .env."""
    from urllib.parse import quote
    import re
    scheme, separator, address = uri.partition('://')
    if not separator or scheme not in ('mongodb', 'mongodb+srv'):
        raise ServiceError('MONGODB_URI must use mongodb:// or mongodb+srv://.')
    userinfo, marker, host = address.rpartition('@')
    if not marker or ':' not in userinfo:
        return uri
    username, password = userinfo.split(':', 1)
    def escaped(value):
        # Keep valid existing percent escapes; quote literal percent and all URI delimiters.
        value = re.sub(r'%(?![0-9A-Fa-f]{2})', '%25', value)
        return quote(value, safe='%')
    return scheme+'://'+escaped(username)+':'+escaped(password)+'@'+host


class MongoMetadata:
    def __init__(self, uri, database, quota):
        from pymongo import AsyncMongoClient
        from pymongo.write_concern import WriteConcern
        from pymongo.errors import InvalidURI
        settings = dict(serverSelectionTimeoutMS=10000, connectTimeoutMS=10000, maxPoolSize=20, appname='story-studio-cloud')
        try:
            self.client = AsyncMongoClient(uri, **settings)
        except InvalidURI as error:
            if 'username and password must be escaped' not in str(error).lower():
                raise ServiceError('MONGODB_URI is invalid. Check the Atlas connection-string format.')
            self.client = AsyncMongoClient(mongo_uri_with_escaped_credentials(uri), **settings)
        self.collection = self.client[database].get_collection('projects_v1', write_concern=WriteConcern('majority'))
        self.quota = quota

    async def initialize(self):
        await self.client.admin.command('ping')
        await self.collection.create_index([('owner', 1), ('local_id', 1)], unique=True)

    async def close(self):
        await self.client.close()

    async def get(self, account, project):
        value = await self.collection.find_one({'_id': project, 'owner': account})
        if not value:
            raise ServiceError('Cloud project not found for this workspace.', 404)
        return value

    async def list(self, account):
        return [value async for value in self.collection.find({'owner': account}, {'objects': 0, 'history': 0}).limit(1000)]

    async def create(self, account, project, local_id, title, salt):
        from pymongo.errors import DuplicateKeyError
        try:
            await self.collection.insert_one({'_id': project, 'owner': account, 'local_id': local_id, 'title': title,
                'salt': salt, 'revision': 0, 'epoch': 0, 'lease': {'id': '', 'expires': EPOCH_ZERO},
                'stored_bytes': 0, 'object_count': 0, 'objects': {}, 'history': [], 'current': None})
        except DuplicateKeyError:
            existing = await self.get(account, project)
            if existing['local_id'] != local_id or existing['salt'] != salt:
                raise ServiceError('Cloud project already exists with different access data.', 409)
        return await self.get(account, project)

    def fence(self, account, project, lease, epoch):
        return {'_id': project, 'owner': account, 'lease.id': lease, 'epoch': epoch,
            '$expr': {'$gt': ['$lease.expires', '$$NOW']}}

    async def acquire(self, account, project, device, request, revision):
        from pymongo import ReturnDocument
        query = {'_id': project, 'owner': account, 'revision': revision,
            '$expr': {'$or': [{'$eq': ['$lease.id', request]}, {'$lte': ['$lease.expires', '$$NOW']}]}}
        result = await self.collection.find_one_and_update(query, [{'$set': {
            'epoch': {'$cond': [{'$and': [{'$eq': ['$lease.id', request]}, {'$gt': ['$lease.expires', '$$NOW']}]}, '$epoch', {'$add': ['$epoch', 1]}]},
            'lease': {'id': request, 'device': device, 'expires': {'$dateAdd': {'startDate': '$$NOW', 'unit': 'second', 'amount': 120}}}}}], return_document=ReturnDocument.AFTER)
        if not result:
            await self.get(account, project)
            raise ServiceError('Cloud project is running on another device or has a newer revision. Sync or restore before resuming.', 409)
        return {'lease': request, 'epoch': result['epoch'], 'expires': result['lease']['expires']}

    async def renew(self, account, project, lease, epoch):
        from pymongo import ReturnDocument
        result = await self.collection.find_one_and_update(self.fence(account, project, lease, epoch),
            [{'$set': {'lease.expires': {'$dateAdd': {'startDate': '$$NOW', 'unit': 'second', 'amount': 120}}}}], return_document=ReturnDocument.AFTER)
        if not result:
            raise ServiceError('Cloud execution lease expired or changed. Saved local results are retained.', 409)
        return {'lease': lease, 'epoch': epoch, 'expires': result['lease']['expires']}

    async def release(self, account, project, lease, epoch):
        result = await self.collection.update_one({'_id': project, 'owner': account, 'lease.id': lease, 'epoch': epoch}, [{'$set': {'lease.expires': '$$NOW'}}])
        if not result.matched_count:
            raise ServiceError('Cloud lease belongs to a different run.', 409)

    async def reserve_object(self, account, project, lease, epoch, digest, size):
        query = self.fence(account, project, lease, epoch)
        query.update({f'objects.{digest}': {'$exists': False}, 'object_count': {'$lt': MAX_OBJECTS}, 'stored_bytes': {'$lte': self.quota-size}})
        result = await self.collection.update_one(query, {'$set': {f'objects.{digest}': {'bytes': size, 'ready': False}}, '$inc': {'stored_bytes': size, 'object_count': 1}})
        if not result.matched_count:
            value = await self.get(account, project)
            existing = value['objects'].get(digest)
            await self.renew(account, project, lease, epoch)
            if not existing or existing['bytes'] != size:
                raise ServiceError('Cloud storage budget or object limit reached. Local files are preserved.', 413)
        return (await self.get(account, project))['objects'][digest]

    async def object_ready(self, account, project, lease, epoch, digest):
        result = await self.collection.update_one(self.fence(account, project, lease, epoch), {'$set': {f'objects.{digest}.ready': True}})
        if not result.matched_count:
            raise ServiceError('Cloud lease changed while uploading.', 409)

    async def commit(self, account, project, lease, epoch, base, operation, snapshot):
        from pymongo import ReturnDocument
        value = await self.get(account, project)
        fingerprint = sha(canonical(snapshot))
        for entry in value['history']:
            if entry['operation'] == operation:
                if entry['fingerprint'] != fingerprint:
                    raise ServiceError('Snapshot operation was reused with different data.', 409)
                return entry['revision']
        for digest, size in snapshot['objects'].items():
            if value['objects'].get(digest) != {'bytes': size, 'ready': True}:
                raise ServiceError('Snapshot contains an unverified cloud object.', 409)
        query = self.fence(account, project, lease, epoch)
        query['revision'] = base
        entry = {'revision': base+1, 'operation': operation, 'fingerprint': fingerprint, 'snapshot': snapshot}
        history = {k: v for k, v in entry.items() if k != 'snapshot'}
        history['manifest'] = snapshot['manifest']
        result = await self.collection.find_one_and_update(query, {'$set': {'current': entry}, '$inc': {'revision': 1},
            '$push': {'history': {'$each': [history], '$slice': -100}}}, return_document=ReturnDocument.AFTER)
        if not result:
            # Reconcile a lost response to a successful commit without advancing twice.
            value = await self.get(account, project)
            for saved in value['history']:
                if saved['operation'] == operation and saved['fingerprint'] == fingerprint:
                    return saved['revision']
            raise ServiceError('Cloud revision changed. Both local and remote work were retained.', 409)
        return result['revision']


class R2Objects:
    def __init__(self, account, access_key, secret, bucket):
        import boto3
        from botocore.config import Config
        self.bucket = bucket
        self.client = boto3.client('s3', endpoint_url=f'https://{account}.r2.cloudflarestorage.com',
            aws_access_key_id=access_key, aws_secret_access_key=secret, region_name='auto',
            config=Config(signature_version='s3v4', retries={'max_attempts': 3, 'mode': 'standard'}, connect_timeout=10, read_timeout=90))

    async def initialize(self):
        await asyncio.to_thread(self.client.head_bucket, Bucket=self.bucket)

    async def put(self, key, data):
        await asyncio.to_thread(self.client.put_object, Bucket=self.bucket, Key=key, Body=data, ContentType='application/octet-stream')

    async def get(self, key):
        def download():
            response = self.client.get_object(Bucket=self.bucket, Key=key)
            try:
                if response['ContentLength'] > 8*1024*1024+28:
                    raise ServiceError('Cloud object exceeds its block limit.')
                return response['Body'].read(8*1024*1024+29)
            finally:
                response['Body'].close()
        return await asyncio.to_thread(download)

    async def close(self):
        await asyncio.to_thread(self.client.close)
