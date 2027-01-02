"""Device-local cloud synchronization. Originals remain in place; uploads use a durable outbox."""
import asyncio
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import shutil
import time
import uuid

from ..access import derive
from ..storage import ServiceError, atomic, valid_id
from .codec import CloudCodec
from .contracts import BLOCK, MAX_FILES, canonical, cloud_id, digest, sha, validate_snapshot
from .local_store import CloudLocalStore
from .transport import CloudTransport


def relative_file(name):
    if not isinstance(name, str) or not name or '\\' in name:
        raise ServiceError('Invalid file in cloud snapshot.')
    parts = name.split('/')
    if any(part in ('', '.', '..') or not re.fullmatch('[a-zA-Z0-9_. -]+', part) for part in parts):
        raise ServiceError('Unsafe cloud snapshot file path.')
    if parts[0] == 'config' or any(p == '.env' or p.startswith('.env.') for p in parts):
        raise ServiceError('Credentials are not project assets.')
    return parts


def validate_completed_files(state, entries):
    sizes = {entry['path']: entry['bytes'] for entry in entries}
    for field in ('audio', 'video'):
        if not isinstance(state.get(field, {}), dict):
            raise ServiceError('Invalid saved task map.')
        for entry in state.get(field, {}).values():
            if entry.get('status') == 'done' and sizes.get(entry.get('file'), 0) <= 0:
                raise ServiceError('A completed asset is missing or empty. Local files and completion flags are retained.')
    if (state.get('render') or {}).get('status') == 'complete' and sizes.get('output/final.mp4', 0) <= 0:
        raise ServiceError('The completed final video is missing. Recovery is required before cloud publication.')


class CloudSync:
    def __init__(self, service, transport=None):
        self.service = service
        self.files = service.files
        self.store = CloudLocalStore(service.repository)
        if transport is None and os.getenv('FLOW_CLOUD_MODE', 'direct').lower() == 'direct':
            from .direct import DirectTransport
            transport = DirectTransport()
        self.transport = transport or CloudTransport()
        self.codec = CloudCodec(self.files.root)
        self.leases, self.locks, self.tasks = {}, {}, {}
        self.account = None

    def initialize(self):
        for identity, journal in self.store.journals():
            self.publish_restore(identity, journal)
        self.store.recover_jobs()

    def publish_restore(self, identity, journal):
        project = journal['project']
        target = self.files.contained(['projects', project])
        stage = self.files.contained(['config', 'cloud-restore', identity])
        backup = self.files.contained(['config', 'cloud-local-backups', identity])
        if stage.exists():
            if target.exists():
                backup.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                if backup.exists():
                    raise ServiceError('Restore journal conflicts with an existing backup. Both copies are retained.', 409)
                target.rename(backup)
            stage.rename(target)
        if not target.is_dir():
            raise ServiceError('Restore journal needs recovery. Original backup is retained.', 409)
        self.service.repository.refresh(project)
        cache = {entry['path']: {**entry, 'stat': [target.joinpath(*entry['path'].split('/')).stat().st_size,
            target.joinpath(*entry['path'].split('/')).stat().st_mtime_ns]} for entry in journal['files']}
        source = self.inventory(project, cache)[1]
        self.store.save_link(project, journal['cloud'], journal['endpoint'], journal['account'], journal['revision'], source, cache)
        self.store.clear_journal(identity)

    def linked(self, project):
        return self.store.link(project)

    async def identity(self):
        result = await self.transport.json('GET', '/status')
        if result.get('protocol') != 1 or not isinstance(result.get('account'), str):
            raise ServiceError('Cloud coordinator protocol mismatch.')
        self.account = result['account']
        return self.account

    async def status(self, project=None):
        result = {'configured': self.transport.configured, 'linked': False, 'mode': 'direct' if hasattr(self.transport, 'values') else 'hosted',
            'missing': [key for key, value in getattr(self.transport, 'values', {}).items() if not value]}
        if project:
            link = self.linked(project)
            pending = self.store.pending(project)
            result.update(linked=bool(link), cloudId=link['cloud_id'] if link else None,
                revision=link['revision'] if link else None, pending=len(pending), error=pending[0]['error'] if pending else None,
                localChanges=bool(link and self.inventory(project, json.loads(link['file_cache']))[1] != link['baseline_hash']))
        return result

    async def check_link(self, project):
        link = self.linked(project)
        if not link:
            raise ServiceError('This project is not linked to cloud storage.')
        if link['endpoint'] != self.transport.endpoint or not self.transport.configured:
            raise ServiceError('Restore the original cloud coordinator URL and token in .env before running this cloud-linked project.', 409)
        if await self.identity() != link['account']:
            raise ServiceError('The cloud token belongs to a different workspace.', 403)
        return link

    async def acquire(self, project):
        if project in self.leases:
            await self.guard(project, force=True)
            return
        link = await self.check_link(project)
        # Recover an acknowledged publication whose HTTP response/local acknowledgement was lost.
        remote = await self.transport.json('GET', '/projects/'+link['cloud_id'])
        self.reconcile_committed(project, remote)
        link = self.linked(project)
        request = self.store.lease_request(project, str(uuid.uuid4()))
        lease = await self.transport.json('POST', '/projects/'+link['cloud_id']+'/lease/acquire',
            {'lease': request, 'device': self.service.device, 'revision': link['revision']})
        self.leases[project] = {**lease, 'until': time.monotonic()+60, 'renewed': time.monotonic()}

    def reconcile_committed(self, project, remote):
        for row in self.store.pending(project):
            details = json.loads(row['details'])
            if remote.get('operation') == row['id'] and remote.get('snapshot') == details['snapshot']:
                self.store.acknowledge(row, remote['revision'])

    async def guard(self, project, force=False):
        if not self.linked(project):
            return
        lease = self.leases.get(project)
        if not lease:
            raise ServiceError('Cloud ownership is required before running this project.', 409)
        if force or time.monotonic()-lease['renewed'] >= 15:
            link = self.linked(project)
            try:
                await self.transport.json('POST', '/projects/'+link['cloud_id']+'/lease/renew', {'lease': lease['lease'], 'epoch': lease['epoch']})
            except Exception:
                lease['until'] = 0
                raise
            lease.update(until=time.monotonic()+60, renewed=time.monotonic())
        if time.monotonic() >= lease['until']:
            raise ServiceError('Cloud ownership could not be confirmed. Pause and reconnect before resuming.', 409)

    def writable(self, project):
        lease = self.leases.get(project)
        if self.linked(project) and (not lease or time.monotonic() >= lease['until']):
            raise ServiceError('Cloud execution authority is unavailable. Local assets are retained.', 409)

    async def release(self, project):
        lease = self.leases.pop(project, None)
        link = self.linked(project)
        if lease and link:
            await self.transport.json('POST', '/projects/'+link['cloud_id']+'/lease/release', {'lease': lease['lease'], 'epoch': lease['epoch']})
            self.store.clear_lease_request(project)

    def inventory(self, project, cache=None):
        cache = cache or {}
        prefix = 'projects/'+project+'/'
        entries = []
        for entry in self.files.inventory(prefix.rstrip('/')):
            name = entry['path'][len(prefix):]
            parts = relative_file(name)
            # Encoder work directories and temporary files are not committed outputs.
            if any(p.startswith('.work') or p.startswith('render-work') or p.startswith('work-') for p in parts) or '/.work/' in name:
                continue
            path = self.files.safe_file(entry['path'])
            stat = path.stat()
            previous = cache.get(name, {})
            checksum = previous.get('sha256') if previous.get('stat') == [stat.st_size, stat.st_mtime_ns] else None
            if not checksum:
                with path.open('rb') as stream:
                    checksum = hashlib.file_digest(stream, 'sha256').hexdigest()
            entries.append({'path': name, 'bytes': stat.st_size, 'sha256': checksum, 'stat': [stat.st_size, stat.st_mtime_ns]})
        if len(entries) > MAX_FILES:
            raise ServiceError('Project contains too many cloud files.')
        source = sha(canonical([{k: v for k, v in entry.items() if k != 'stat'} for entry in entries]))
        return entries, source

    async def link(self, project, key):
        self.service.reserve(project)
        try:
            return await self._link(project, key)
        finally:
            try:
                await self.release(project)
            finally:
                self.service.access.reservations.discard(project)

    async def _link(self, project, key):
        if not key or not self.service.access.record(project):
            raise ServiceError('Set a project password and unlock it before enabling cloud sync.', 403)
        account = await self.identity()
        record = self.service.access.record(project)
        state = json.loads(self.service.repository.checkpoint(project))
        link = self.linked(project)
        identity = link['cloud_id'] if link else str(uuid.uuid4())
        # Commit the stable identity before networking, so a retry after a lost response
        # cannot create a second remote project.
        if not link:
            self.store.save_link(project, identity, self.transport.endpoint, account)
        elif link['endpoint'] != self.transport.endpoint or link['account'] != account:
            raise ServiceError('Existing cloud link belongs to another coordinator/workspace.', 409)
        await self.transport.json('POST', '/projects', {'id': identity, 'local_id': project, 'title': state['title'], 'salt': record['salt']})
        # A marker prevents an older, panel-owned backend from silently running this project offline.
        state['cloudManaged'] = {'id': identity, 'endpoint': self.transport.endpoint}
        self.service.repository.save_checkpoint(project, json.dumps(state, ensure_ascii=False, indent=2).encode())
        return await self.sync(project, key, owned=True)

    async def encrypted_parts(self, key, cloud, name, stream, directory, refs):
        parts = []
        index = 0
        while True:
            data = stream.read(BLOCK)
            if not data and index:
                break
            encrypted = await self.codec.transform('seal', key, data, cloud, name, index)
            checksum = sha(encrypted)
            atomic(directory / checksum, encrypted)
            refs[checksum] = len(encrypted)
            parts.append({'digest': checksum, 'bytes': len(encrypted)})
            index += 1
            if not data:
                break
        return parts

    async def prepare(self, project, key):
        import io
        link = self.linked(project)
        old_cache = json.loads(link['file_cache'])
        self.service.context.capture(project)
        entries, source = self.inventory(project, old_cache)
        validate_completed_files(json.loads(self.service.repository.checkpoint(project)), entries)
        if source == link['baseline_hash']:
            remote = await self.transport.json('GET', '/projects/'+link['cloud_id'])
            if (remote.get('snapshot') or {}).get('context'):
                return
        operation = str(uuid.uuid4())
        directory = self.files.contained(['config', 'cloud-spool', operation])
        directory.mkdir(parents=True, mode=0o700)
        refs, cache = {}, {}
        try:
            manifest_files = []
            for entry in entries:
                await self.guard(project)
                name = entry['path']
                previous = old_cache.get(name)
                if previous and previous['sha256'] == entry['sha256'] and previous['bytes'] == entry['bytes']:
                    parts = previous['parts']
                    refs.update({p['digest']: p['bytes'] for p in parts})
                else:
                    path = self.files.safe_file('projects/'+project+'/'+name)
                    with path.open('rb') as stream:
                        parts = await self.encrypted_parts(key, link['cloud_id'], name, stream, directory, refs)
                    after = path.stat()
                    if [after.st_size, after.st_mtime_ns] != entry['stat']:
                        raise ServiceError('Project changed while taking a cloud snapshot. Retry after pausing.', 409)
                cache[name] = {**entry, 'parts': parts}
                stat = self.files.safe_file('projects/'+project+'/'+name).stat()
                from datetime import datetime, timezone
                manifest_files.append({**{k: v for k, v in cache[name].items() if k != 'stat'},
                    'createdAt': datetime.fromtimestamp(stat.st_birthtime, timezone.utc).isoformat() if hasattr(stat, 'st_birthtime') else None,
                    'modifiedAt': datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat()})
            access = self.service.access.record(project)
            manifest = canonical({'format': 1, 'project': project, 'access': access, 'files': manifest_files})
            if len(manifest) > 16*1024*1024:
                raise ServiceError('Project cloud manifest is too large.')
            manifest_parts = await self.encrypted_parts(key, link['cloud_id'], '__manifest__', io.BytesIO(manifest), directory, refs)
            if self.inventory(project, cache)[1] != source:
                raise ServiceError('Project changed during cloud snapshot. Originals are retained.', 409)
            from .context import encode
            context = self.service.context.capture(project, persist=False)
            if json.loads(self.files.safe_file('projects/'+project+'/project-state.json').read_bytes()) != context['state'] or self.inventory(project, cache)[1] != source:
                raise ServiceError('Project context changed during cloud publication. Local files are retained.', 409)
            context['files'] = manifest_files
            context['dependencies'] = {'audio': context['state'].get('audio', {}), 'visuals': context['state'].get('video', {}),
                'assembly': context['documents'].get('assets/assembly.json')}
            encrypted_context = await encode(self.codec, key, link['cloud_id'], context)
            snapshot = {'context': encrypted_context, 'format': 1, 'manifest': {'parts': manifest_parts, 'sha256': sha(manifest), 'bytes': len(manifest)}, 'objects': refs}
            self.store.enqueue(operation, project, link['revision'], source, {'snapshot': snapshot, 'cache': cache})
        except BaseException:
            # Incomplete staging never becomes a cloud snapshot.
            shutil.rmtree(directory, ignore_errors=True)
            raise

    async def drain(self, project, job=None):
        link = self.linked(project)
        for row in self.store.pending(project):
            details = json.loads(row['details'])
            self.store.outbox_status(row['id'], 'uploading')
            try:
                for index, (checksum, size) in enumerate(details['snapshot']['objects'].items()):
                    await self.guard(project)
                    spool = self.files.contained(['config', 'cloud-spool', row['id'], checksum])
                    if spool.is_file():
                        data = spool.read_bytes()
                        if sha(data) != checksum or len(data) != size:
                            raise ServiceError('Local upload staging checksum mismatch. Original media is retained.')
                        lease = self.leases[project]
                        receipt = (await self.transport.request('PUT', '/projects/'+link['cloud_id']+'/objects/'+checksum,
                            content=data, headers={'X-Cloud-Lease': lease['lease'], 'X-Cloud-Epoch': str(lease['epoch'])})).json()
                        if receipt.get('sha256') != checksum or receipt.get('bytes') != size:
                            raise ServiceError('Cloud upload receipt did not match its bytes.')
                    # Reused objects have already been verified by a previous committed snapshot.
                    if job:
                        job['progress'] = min(95, int(95*(index+1)/len(details['snapshot']['objects'])))
                        self.store.save_job(job)
                await self.guard(project, force=True)
                lease = self.leases[project]
                result = await self.transport.json('POST', '/projects/'+link['cloud_id']+'/snapshots', {
                    'lease': lease['lease'], 'epoch': lease['epoch'], 'base': row['base_revision'], 'operation': row['id'], 'snapshot': details['snapshot']})
                self.store.acknowledge(row, result['revision'])
                shutil.rmtree(self.files.contained(['config', 'cloud-spool', row['id']]), ignore_errors=True)
            except Exception as error:
                self.store.outbox_status(row['id'], 'conflict' if getattr(error, 'status', 0) == 409 else 'ready', str(error))
                raise

    async def sync(self, project, key, owned=False, job=None):
        if not key:
            raise ServiceError('Unlock the protected project before cloud sync.', 403)
        lock = self.locks.setdefault(project, asyncio.Lock())
        async with lock:
            held = project in self.leases
            reserved = False
            if not held:
                if self.service.access.active(project):
                    raise ServiceError('The running workflow owns this project. Stop it before manual cloud sync.', 409)
                if not owned:
                    self.service.reserve(project); reserved = True
            try:
                if not held:
                    await self.acquire(project)
                await self.drain(project, job)
                await self.prepare(project, key)
                await self.drain(project, job)
                return {'id': project, 'cloudId': self.linked(project)['cloud_id'], 'revision': self.linked(project)['revision'], 'synced': True}
            finally:
                try:
                    if not held and not owned:
                        await self.release(project)
                finally:
                    if reserved:
                        self.service.access.reservations.discard(project)

    async def read_parts(self, key, cloud, name, parts):
        if not isinstance(parts, list) or not 0 < len(parts) <= 4096:
            raise ServiceError('Invalid encrypted file parts.')
        for index, part in enumerate(parts):
            checksum = digest(part.get('digest'))
            data = (await self.transport.request('GET', '/projects/'+cloud+'/objects/'+checksum)).content
            if len(data) != part.get('bytes') or sha(data) != checksum:
                raise ServiceError('Cloud download checksum mismatch. Existing local files were retained.')
            yield await self.codec.transform('open', key, data, cloud, name, index)

    async def load_context(self, project, key, migrate=True):
        if not self.linked(project):
            return {'source': 'local-only', 'revision': None, 'context': self.service.context.capture(project, persist=False)}
        link = await self.check_link(project)
        remote = await self.transport.json('GET', '/projects/'+link['cloud_id'])
        self.reconcile_committed(project, remote)
        link = self.linked(project)
        dirty = self.inventory(project, json.loads(link['file_cache']))[1] != link['baseline_hash']
        if remote['revision'] != link['revision']:
            if dirty or self.store.pending(project) or self.service.access.active(project) or project in self.service.access.reservations:
                raise ServiceError('MongoDB has a newer context and this device has pending work. Both versions are retained; resolve synchronization before resuming.', 409)
            await self.restore(link['cloud_id'], None, refresh=True, key_override=key)
            link = self.linked(project)
            remote = await self.transport.json('GET', '/projects/'+link['cloud_id'])
            if remote['revision'] != link['revision']:
                raise ServiceError('Cloud context changed while refreshing. Retry after the other device stops.', 409)
            dirty = False
        if not (remote.get('snapshot') or {}).get('context'):
            if migrate and not self.service.access.active(project) and project not in self.service.access.reservations:
                await self.sync(project, key)
                return await self.load_context(project, key, migrate=False)
            return {'source': 'legacy-cache', 'revision': link['revision'], 'context': self.service.context.capture(project, persist=False)}
        from .context import decode
        context = await decode(self.codec, key, link['cloud_id'], remote['snapshot']['context'])
        if context['project'] != project:
            raise ServiceError('MongoDB context project identity mismatch.')
        if dirty and remote['revision'] == link['revision']:
            return {'source': 'local-pending', 'revision': link['revision'], 'context': self.service.context.capture(project, persist=False)}
        if json.loads(self.service.repository.checkpoint(project)) != context['state']:
            raise ServiceError('MongoDB context and the verified local checkpoint disagree. Review synchronization before resuming.', 409)
        # These files are a compatibility cache of the immutable MongoDB prompt versions.
        self.service.context.verify_prompts(project, context)
        return {'source': 'mongodb', 'revision': remote['revision'], 'context': context}

    async def restore(self, cloud, password, refresh=False, job=None, key_override=None):
        cloud_id(cloud)
        remote = await self.transport.json('GET', '/projects/'+cloud)
        account = await self.identity()
        validate_snapshot(remote.get('snapshot'))
        project = remote.get('local_id')
        if not valid_id(project) or not remote.get('snapshot'):
            raise ServiceError('Cloud snapshot is not ready for restore.')
        if key_override is None:
            key, verifier = await asyncio.to_thread(derive, password, remote['salt'])
        else:
            import base64
            key = key_override
            verifier = base64.b64encode(hmac.new(key, b'flow-studio-project-verifier-v1', hashlib.sha256).digest()).decode()
        target = self.files.contained(['projects', project])
        link = self.linked(project)
        if (self.files.root/'projects'/project).is_symlink():
            raise ServiceError('Symlink project paths cannot be restored.')
        if target.exists():
            if not refresh or not link or link['cloud_id'] != cloud:
                raise ServiceError('This project already exists locally. Use Refresh from cloud after syncing local changes.', 409)
            if self.service.access.active(project) or project in self.service.access.reservations:
                raise ServiceError('Stop this project before refreshing from cloud.', 409)
            if self.store.pending(project) or self.inventory(project, json.loads(link['file_cache']))[1] != link['baseline_hash']:
                raise ServiceError('Local changes conflict with cloud refresh. Both copies are retained; sync this device first.', 409)
        self.service.access.reservations.add(project)
        restore_id = str(uuid.uuid4())
        stage = self.files.contained(['config', 'cloud-restore', restore_id])
        stage.mkdir(parents=True, mode=0o700)
        manifest = None
        published = False
        try:
            descriptor = remote['snapshot']['manifest']
            if descriptor.get('bytes', 0) > 16*1024*1024:
                raise ServiceError('Cloud manifest exceeds the restore limit.')
            raw_parts = [part async for part in self.read_parts(key, cloud, '__manifest__', descriptor['parts'])]
            raw = b''.join(raw_parts)
            if len(raw) != descriptor.get('bytes') or sha(raw) != descriptor.get('sha256'):
                raise ServiceError('Cloud manifest failed verification.')
            manifest = json.loads(raw)
            record = manifest['access']
            if manifest.get('format') != 1 or manifest.get('project') != project or record.get('salt') != remote['salt'] or not hmac.compare_digest(record.get('verifier', ''), verifier):
                raise ServiceError('Project password or cloud manifest is invalid.', 403)
            entries = manifest.get('files')
            if not isinstance(entries, list) or not 0 < len(entries) <= MAX_FILES:
                raise ServiceError('Invalid project file manifest.')
            seen = set()
            for index, entry in enumerate(entries):
                name = entry.get('path')
                parts = relative_file(name)
                if name in seen:
                    raise ServiceError('Duplicate file in cloud snapshot.')
                seen.add(name)
                file = stage.joinpath(*parts)
                file.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                total, checksum = 0, hashlib.sha256()
                with file.open('xb') as stream:
                    os.chmod(file, 0o600)
                    async for part in self.read_parts(key, cloud, name, entry['parts']):
                        total += len(part); checksum.update(part); stream.write(part)
                        if total > entry['bytes']:
                            raise ServiceError('Restored file exceeds its declared size.')
                    stream.flush(); os.fsync(stream.fileno())
                if total != entry['bytes'] or checksum.hexdigest() != entry['sha256']:
                    raise ServiceError('Restored file checksum mismatch. Original project was retained.')
                if job:
                    job['progress'] = int(90*(index+1)/len(entries)); self.store.save_job(job)
            if 'project-state.json' not in seen:
                raise ServiceError('Cloud snapshot has no project checkpoint.')
            state = json.loads((stage/'project-state.json').read_bytes())
            if state.get('id') != project or state.get('version', 1) != 1:
                raise ServiceError('Unsupported or mismatched project checkpoint.')
            validate_completed_files(state, manifest['files'])
            if remote['snapshot'].get('context'):
                from .context import decode
                committed = await decode(self.codec, key, cloud, remote['snapshot']['context'])
                if committed['project'] != project or committed['state'] != state:
                    raise ServiceError('MongoDB context and R2 checkpoint disagree. Nothing was overwritten.')
                if committed.get('files') != manifest['files'] or committed['prompts'] != json.loads((stage/'assets/prompt-registry.json').read_bytes()):
                    raise ServiceError('MongoDB context and R2 prompt history disagree. Nothing was overwritten.')
            if refresh and target.exists() and self.inventory(project, json.loads(link['file_cache']))[1] != link['baseline_hash']:
                raise ServiceError('Local files changed during cloud download. Nothing was overwritten.', 409)
            existing_record = self.service.access.record(project)
            if existing_record and existing_record != record:
                raise ServiceError('Existing project password record differs. Nothing was overwritten.', 409)
            # Install the encrypted snapshot's unchanged access record before publishing files.
            # If the process stops here, the staged files remain recoverable and restore may retry.
            atomic(self.service.access.record_path(project), canonical(record))
            journal = {'project': project, 'cloud': cloud, 'endpoint': self.transport.endpoint, 'account': account,
                'revision': remote['revision'], 'files': manifest['files']}
            self.store.journal(restore_id, journal)
            self.publish_restore(restore_id, journal)
            published = True
            return {'id': project, 'revision': remote['revision'], 'restored': True}
        finally:
            self.service.access.reservations.discard(project)
            if not published and not any(identity == restore_id for identity, _ in self.store.journals()):
                shutil.rmtree(stage, ignore_errors=True)

    def start_job(self, action, project=None, key=None, cloud=None, password=None, local_lease=None):
        identity = str(uuid.uuid4())
        job = {'id': identity, 'action': action, 'project': project, 'status': 'running', 'progress': 0}
        if any(not task.done() and saved.get('project') == project for task, saved in self.tasks.values()):
            raise ServiceError('A cloud transfer for this project is already running.', 409)
        self.store.save_job(job)
        async def perform():
            try:
                if action == 'link':
                    result = await self.link(project, key)
                elif action == 'sync':
                    result = await self.sync(project, key, job=job)
                else:
                    result = await self.restore(cloud, password, action == 'refresh', job)
                job.update(status='complete', progress=100, result=result)
            except Exception as error:
                job.update(status='failed', errorStatus=getattr(error, 'status', 503), error=str(error) if isinstance(error, ServiceError) else 'Cloud transfer failed. Local files and pending uploads are retained.')
            finally:
                if local_lease:
                    try:
                        await self.release(project)
                    except Exception:
                        pass
                    self.service.access.release(project, local_lease)
                self.store.save_job(job)
                self.tasks.pop(identity, None)
        task = asyncio.create_task(perform())
        self.tasks[identity] = (task, job)
        return {'id': identity, 'status': 'running'}

    def start_bulk(self, projects):
        if any(job.get('action') == 'sync-all' for _, job in self.tasks.values()):
            raise ServiceError('Sync All is already running.', 409)
        identity = str(uuid.uuid4())
        job = {'id': identity, 'action': 'sync-all', 'project': None, 'status': 'running', 'progress': 0, 'results': []}
        self.store.save_job(job)
        async def perform():
            try:
                for index, (project, key) in enumerate(projects):
                    try:
                        result = await (self.sync(project, key) if self.linked(project) else self.link(project, key))
                        job['results'].append({'project': project, 'status': 'complete', 'revision': result['revision']})
                    except Exception as error:
                        job['results'].append({'project': project, 'status': 'failed', 'error': str(error) if isinstance(error, ServiceError) else 'Transfer failed; local data retained.'})
                    job['progress'] = int(100*(index+1)/len(projects))
                    self.store.save_job(job)
                job['status'] = 'complete'
                job['partial'] = any(entry['status'] != 'complete' for entry in job['results'])
            finally:
                self.store.save_job(job)
                self.tasks.pop(identity, None)
        task = asyncio.create_task(perform())
        self.tasks[identity] = (task, job)
        return {'id': identity}

    async def close(self):
        if self.tasks:
            await asyncio.gather(*(task for task, _ in list(self.tasks.values())), return_exceptions=True)
        await self.codec.close()
        await self.transport.close()
