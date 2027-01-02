"""Authenticated storage inspection; does not mutate project or generation state."""
import json
import mimetypes
import re
from datetime import datetime, timezone

from .storage import ServiceError
from .cloud.client import relative_file


def redact(value):
    if isinstance(value, dict):
        def sensitive(key):
            name = re.sub('[^a-z0-9]', '', key.lower())
            return name == 'key' or any(word in name for word in
                ('password','verifier','token','secret','cookie','authorization','session','salt','apikey','accesskey','privatekey','credential','keybase64'))
        return {key: redact(item) for key, item in value.items() if not sensitive(key)}
    if isinstance(value, list):
        return [redact(item) for item in value]
    return value


def stamp(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat() if value is not None else None


class StorageBrowser:
    def __init__(self, service):
        self.service = service

    async def manifest(self, project, key):
        cloud = self.service.cloud
        link = await cloud.check_link(project)
        remote = await cloud.transport.json('GET', '/projects/'+link['cloud_id'])
        snapshot = remote.get('snapshot')
        if not snapshot:
            raise ServiceError('Cloud snapshot is not ready.', 409)
        descriptor = snapshot['manifest']
        if descriptor['bytes'] > 16*1024*1024:
            raise ServiceError('Cloud manifest is too large.')
        from .cloud.contracts import sha
        raw = b''.join([part async for part in cloud.read_parts(key, link['cloud_id'], '__manifest__', descriptor['parts'])])
        if len(raw) != descriptor['bytes'] or sha(raw) != descriptor['sha256']:
            raise ServiceError('Cloud manifest verification failed.')
        value = json.loads(raw)
        if value.get('project') != project:
            raise ServiceError('Cloud project identity mismatch.')
        return link, remote, value

    async def inspect(self, project, key, location):
        state = json.loads(self.service.repository.checkpoint(project))
        link = self.service.cloud.linked(project)
        remote_entries, remote = {}, None
        context = None
        cloud_error = None
        if link:
            try:
                _, remote, manifest = await self.manifest(project, key)
                remote_entries = {entry['path']: entry for entry in manifest['files']}
                if location == 'cloud':
                    if remote.get('snapshot', {}).get('context'):
                        from .cloud.context import decode
                        context = await decode(self.service.cloud.codec, key, link['cloud_id'], remote['snapshot']['context'])
                        if context['project'] != project:
                            raise ServiceError('MongoDB context identity mismatch.')
                        state = context['state']
                    else:
                        state = json.loads(await self.cloud_file(project, key, 'project-state.json'))
            except ServiceError as error:
                if location == 'cloud':
                    raise
                cloud_error = str(error)
        if location == 'cloud' and not link:
            raise ServiceError('Back up this unlocked project to cloud storage first.', 409)
        local, _ = self.service.cloud.inventory(project, json.loads(link['file_cache']) if link else {})
        local_entries = {entry['path']: entry for entry in local}
        tasks = {}
        for kind in ('audio', 'video'):
            for identity, entry in state.get(kind, {}).items():
                if entry.get('file'):
                    tasks.setdefault(entry['file'], []).append({'id': identity, 'kind': kind, 'status': entry.get('status')})
        rows = []
        entries = remote_entries if location == 'cloud' else local_entries
        for name, entry in sorted(entries.items()):
            relative_file(name)
            cached = local_entries.get(name)
            stored = remote_entries.get(name)
            path = self.service.files.safe_file('projects/'+project+'/'+name)
            stat = path.stat() if path.is_file() else None
            rows.append({'path': name, 'name': name.rsplit('/',1)[-1], 'project': project,
                'type': mimetypes.guess_type(name)[0] or 'application/octet-stream', 'bytes': entry['bytes'],
                'tasks': tasks.get(name, []), 'local': bool(cached), 'cloud': None if cloud_error else bool(stored),
                'created': (entry.get('createdAt') if location == 'cloud' else stamp(getattr(stat, 'st_birthtime', None)) if stat else None),
                'modified': (entry.get('modifiedAt') if location == 'cloud' else stamp(stat.st_mtime) if stat else None),
                'sync': 'cloud-unavailable' if cloud_error else 'synced' if cached and stored and cached['sha256'] == stored['sha256'] else 'modified' if cached and stored else 'cloud-only' if stored else 'local-only',
                'objectKeys': ['projects/'+link['cloud_id']+'/'+part['digest'] for part in stored['parts']] if stored else []})
        return {'project': project, 'location': location, 'revision': remote['revision'] if remote else None,
            'metadata': redact({k:v for k,v in context.items() if k != 'access'} if context else {'id': project, 'title': state.get('title'), 'settings': state.get('settings'),
                'operations': state.get('operations'), 'audio': state.get('audio'), 'video': state.get('video'),
                'history': state.get('logs'), 'visualPlans': state.get('visualPlans'), 'render': state.get('render'),
                'created': state.get('created'), 'updated': state.get('updated')}),
            'files': rows, 'cloudError': cloud_error, 'metadataSource': 'MongoDB encrypted project context and immutable prompt versions' if context else 'Verified R2 checkpoint and MongoDB revision/asset references' if location == 'cloud' else 'Local checkpoint; cloud comparison when available'}

    async def cloud_file(self, project, key, name, revision=None):
        relative_file(name)
        link, remote, manifest = await self.manifest(project, key)
        if revision is not None and (type(revision) is not int or revision != remote['revision']):
            raise ServiceError('The cloud revision changed. Reload project context before viewing this file.',409)
        entry = next((entry for entry in manifest['files'] if entry['path'] == name), None)
        if not entry:
            raise ServiceError('Cloud file not found.', 404)
        # Bound previews/downloads in this first inspection increment; normal restore streams large files.
        if entry['bytes'] > 256*1024*1024:
            raise ServiceError('Use project restore for files larger than 256 MiB.', 413)
        from .cloud.contracts import sha
        data = b''.join([part async for part in self.service.cloud.read_parts(key, link['cloud_id'], name, entry['parts'])])
        if len(data) != entry['bytes'] or sha(data) != entry['sha256']:
            raise ServiceError('Cloud file checksum mismatch.')
        return data
