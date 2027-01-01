"""Deploy separately behind HTTPS. This service never reads a device's project directory."""
import hashlib
import hmac
import os
import re
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from starlette.responses import JSONResponse, Response

from ..api import body, payload
from ..storage import ServiceError, valid_id
from .contracts import BLOCK, cloud_id, digest, sha, validate_snapshot
from .providers import MongoMetadata, R2Objects


def create_cloud_app(metadata=None, objects=None, accounts=None):
    # Account credentials are workspace-scoped bearer secrets provisioned by the owner.
    # Optional multi-workspace deployments inject/configure a hash -> workspace mapping.
    if accounts is None:
        token = os.getenv('FLOW_CLOUD_SERVER_TOKEN', '')
        if len(token) < 32:
            raise ServiceError('Set FLOW_CLOUD_SERVER_TOKEN to a random secret of at least 32 characters.')
        accounts = {hashlib.sha256(token.encode()).hexdigest(): (os.getenv('FLOW_CLOUD_WORKSPACE') or 'personal')}
    if metadata is None:
        uri = os.getenv('MONGODB_URI', '')
        if not uri:
            raise ServiceError('Set MONGODB_URI on the cloud coordinator.')
        metadata = MongoMetadata(uri, (os.getenv('MONGODB_DATABASE') or 'story_studio'), int((os.getenv('FLOW_CLOUD_PROJECT_QUOTA_BYTES') or str(4*1024**3))))
    if objects is None:
        names = ['CLOUDFLARE_R2_ACCOUNT_ID', 'CLOUDFLARE_R2_ACCESS_KEY_ID', 'CLOUDFLARE_R2_SECRET_ACCESS_KEY', 'CLOUDFLARE_R2_BUCKET']
        if not all(os.getenv(name) for name in names):
            raise ServiceError('Set the Cloudflare R2 variables on the cloud coordinator.')
        if not re.fullmatch('[a-f0-9]{32}', os.getenv(names[0], '')):
            raise ServiceError('Invalid Cloudflare R2 account ID.')
        objects = R2Objects(*(os.environ[name] for name in names))

    @asynccontextmanager
    async def lifespan(app):
        try:
            await metadata.initialize()
            await objects.initialize()
            yield
        finally:
            await metadata.close()
            await objects.close()
    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware('http')
    async def secure(request, call_next):
        try:
            token = request.headers.get('authorization', '')
            token = token[7:] if token.startswith('Bearer ') else ''
            token_hash = hashlib.sha256(token.encode()).hexdigest()
            account = next((value for key, value in accounts.items() if hmac.compare_digest(key, token_hash)), None)
            if not account:
                raise ServiceError('Cloud workspace authentication failed.', 401)
            request.state.account = account
            response = await call_next(request)
        except Exception as error:
            response = JSONResponse({'error': str(error) if isinstance(error, ServiceError) else 'Cloud service is unavailable. Local work is retained.'},
                status_code=error.status if isinstance(error, ServiceError) else 503)
        response.headers['Cache-Control'] = 'no-store'
        return response

    def public(value):
        current = value.get('current')
        return {'id': value['_id'], 'local_id': value['local_id'], 'title': value['title'], 'salt': value['salt'],
            'revision': value['revision'], 'operation': current['operation'] if current else None, 'snapshot': current['snapshot'] if current else None,
            'stored_bytes': value['stored_bytes'], 'owner_device': value.get('lease', {}).get('device')}

    @app.get('/c1/status')
    async def status(request: Request):
        return {'ok': True, 'account': request.state.account, 'protocol': 1}

    @app.get('/c1/projects')
    async def projects(request: Request):
        return [public(value) for value in await metadata.list(request.state.account)]

    @app.post('/c1/projects')
    async def create(request: Request):
        data = await payload(request)
        project = cloud_id(data.get('id'))
        if not valid_id(data.get('local_id')) or not isinstance(data.get('title'), str) or len(data['title']) > 1000 or not isinstance(data.get('salt'), str) or not re.fullmatch('[A-Za-z0-9+/=]{16,128}', data['salt']):
            raise ServiceError('Invalid cloud project metadata.')
        return public(await metadata.create(request.state.account, project, data['local_id'], data['title'], data['salt']))

    @app.get('/c1/projects/{project}')
    async def get(request: Request, project: str):
        return public(await metadata.get(request.state.account, cloud_id(project)))

    @app.post('/c1/projects/{project}/lease/{action}')
    async def lease_action(request: Request, project: str, action: str):
        cloud_id(project)
        data = await payload(request)
        lease = cloud_id(data.get('lease'))
        if action == 'acquire':
            if not valid_id(data.get('device')) or type(data.get('revision')) is not int or data['revision'] < 0:
                raise ServiceError('Invalid cloud run request.')
            return await metadata.acquire(request.state.account, project, data['device'], lease, data['revision'])
        if type(data.get('epoch')) is not int or data['epoch'] < 1:
            raise ServiceError('Invalid cloud lease epoch.')
        if action == 'renew':
            return await metadata.renew(request.state.account, project, lease, data['epoch'])
        if action == 'release':
            await metadata.release(request.state.account, project, lease, data['epoch'])
            return {'ok': True}
        raise ServiceError('Unknown cloud lease action.', 404)

    @app.api_route('/c1/projects/{project}/objects/{checksum}', methods=['PUT', 'GET'])
    async def transfer(request: Request, project: str, checksum: str):
        cloud_id(project); digest(checksum)
        account = request.state.account
        key = f'projects/{project}/{checksum}'
        if request.method == 'PUT':
            lease = cloud_id(request.headers.get('x-cloud-lease'))
            try:
                epoch = int(request.headers.get('x-cloud-epoch', ''))
            except ValueError:
                raise ServiceError('Invalid cloud lease epoch.')
            data = await body(request, BLOCK+28)
            if len(data) < 28 or sha(data) != checksum:
                raise ServiceError('Cloud upload checksum mismatch.')
            entry = await metadata.reserve_object(account, project, lease, epoch, checksum, len(data))
            if not entry['ready']:
                await objects.put(key, data)
                received = await objects.get(key)
                if len(received) != len(data) or sha(received) != checksum:
                    raise ServiceError('Cloud object verification failed.', 502)
                await metadata.object_ready(account, project, lease, epoch, checksum)
            return {'sha256': checksum, 'bytes': len(data)}
        value = await metadata.get(account, project)
        entry = value['objects'].get(checksum)
        if not entry or not entry['ready']:
            raise ServiceError('Verified cloud object not found.', 404)
        data = await objects.get(key)
        if len(data) != entry['bytes'] or sha(data) != checksum:
            raise ServiceError('Cloud download checksum mismatch.', 502)
        return Response(data, media_type='application/octet-stream')

    @app.post('/c1/projects/{project}/snapshots')
    async def commit(request: Request, project: str):
        cloud_id(project)
        data = await payload(request)
        for name in ['lease', 'operation']:
            cloud_id(data.get(name))
        if type(data.get('epoch')) is not int or type(data.get('base')) is not int or data['base'] < 0:
            raise ServiceError('Invalid snapshot revision.')
        snapshot = validate_snapshot(data.get('snapshot'))
        revision = await metadata.commit(request.state.account, project, data['lease'], data['epoch'], data['base'], data['operation'], snapshot)
        return {'revision': revision, 'operation': data['operation']}
    return app
