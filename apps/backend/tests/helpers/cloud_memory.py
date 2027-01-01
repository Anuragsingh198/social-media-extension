"""Contract test providers. These do not replace MongoDB/R2 in the application."""
import asyncio
from copy import deepcopy
import time

from story_studio.cloud.contracts import canonical, sha
from story_studio.storage import ServiceError


class MemoryMetadata:
    def __init__(self, quota=2**32):
        self.projects = {}
        self.lock = asyncio.Lock()
        self.clock = time.time
        self.quota = quota

    async def initialize(self): pass
    async def close(self): pass

    async def get(self, account, project):
        value = self.projects.get(project)
        if not value or value['owner'] != account:
            raise ServiceError('Cloud project not found for this workspace.', 404)
        return deepcopy(value)

    async def list(self, account):
        return [deepcopy(v) for v in self.projects.values() if v['owner'] == account]

    async def create(self, account, project, local_id, title, salt):
        async with self.lock:
            if project in self.projects:
                value = await self.get(account, project)
                if value['local_id'] != local_id or value['salt'] != salt:
                    raise ServiceError('Cloud identity conflict.', 409)
                return value
            if any(v['owner'] == account and v['local_id'] == local_id for v in self.projects.values()):
                raise ServiceError('Project identity already exists.', 409)
            self.projects[project] = {'_id': project, 'owner': account, 'local_id': local_id, 'title': title, 'salt': salt,
                'revision': 0, 'epoch': 0, 'lease': {'id': '', 'expires': 0}, 'objects': {}, 'stored_bytes': 0,
                'object_count': 0, 'history': [], 'current': None}
            return await self.get(account, project)

    async def acquire(self, account, project, device, request, revision):
        async with self.lock:
            value = self.projects[project]
            await self.get(account, project)
            if value['revision'] != revision or (value['lease']['expires'] > self.clock() and value['lease']['id'] != request):
                raise ServiceError('Cloud lease or revision conflict.', 409)
            if value['lease']['id'] != request or value['lease']['expires'] <= self.clock():
                value['epoch'] += 1
            value['lease'] = {'id': request, 'device': device, 'expires': self.clock()+120}
            return {'lease': request, 'epoch': value['epoch'], 'expires': value['lease']['expires']}

    async def fenced(self, account, project, lease, epoch):
        value = self.projects[project]
        await self.get(account, project)
        if value['epoch'] != epoch or value['lease']['id'] != lease or value['lease']['expires'] <= self.clock():
            raise ServiceError('Cloud execution ownership changed.', 409)
        return value

    async def renew(self, account, project, lease, epoch):
        async with self.lock:
            value = await self.fenced(account, project, lease, epoch)
            value['lease']['expires'] = self.clock()+120
            return {'lease': lease, 'epoch': epoch, 'expires': value['lease']['expires']}

    async def release(self, account, project, lease, epoch):
        async with self.lock:
            value = self.projects[project]
            await self.get(account, project)
            if value['epoch'] != epoch or value['lease']['id'] != lease:
                raise ServiceError('Cloud lease belongs to a different run.', 409)
            value['lease']['expires'] = 0

    async def reserve_object(self, account, project, lease, epoch, digest, size):
        async with self.lock:
            value = await self.fenced(account, project, lease, epoch)
            if digest not in value['objects']:
                if value['stored_bytes']+size > self.quota:
                    raise ServiceError('Cloud storage budget reached. Local files are preserved.', 413)
                value['stored_bytes'] += size; value['object_count'] += 1
                value['objects'][digest] = {'bytes': size, 'ready': False}
            return deepcopy(value['objects'][digest])

    async def object_ready(self, account, project, lease, epoch, digest):
        async with self.lock:
            value = await self.fenced(account, project, lease, epoch)
            value['objects'][digest]['ready'] = True

    async def commit(self, account, project, lease, epoch, base, operation, snapshot):
        async with self.lock:
            value = self.projects[project]
            await self.get(account, project)
            fingerprint = sha(canonical(snapshot))
            for entry in value['history']:
                if entry['operation'] == operation:
                    if entry['fingerprint'] != fingerprint:
                        raise ServiceError('Operation input changed.', 409)
                    return entry['revision']
            await self.fenced(account, project, lease, epoch)
            if value['revision'] != base:
                raise ServiceError('Cloud revision changed. Both copies retained.', 409)
            for digest, size in snapshot['objects'].items():
                if value['objects'].get(digest) != {'bytes': size, 'ready': True}:
                    raise ServiceError('Unverified cloud object.', 409)
            value['revision'] += 1
            entry = {'revision': value['revision'], 'operation': operation, 'fingerprint': fingerprint, 'snapshot': deepcopy(snapshot)}
            value['history'].append(entry); value['current'] = entry
            return value['revision']


class MemoryObjects:
    def __init__(self):
        self.data = {}; self.uploads = 0; self.corrupt = False; self.fail_after = None
    async def initialize(self): pass
    async def close(self): pass
    async def put(self, key, data):
        self.uploads += 1
        if self.fail_after is not None and self.uploads > self.fail_after:
            raise ServiceError('Simulated interrupted upload.', 503)
        self.data[key] = data
    async def get(self, key):
        data = self.data[key]
        return data[:-1]+bytes([data[-1]^1]) if self.corrupt else data
