"""In-process coordinator for trusted personal devices; cloud credentials stay in .env."""
import asyncio
import hashlib
import os
import secrets
from urllib.parse import urlsplit

import httpx

from ..storage import ServiceError
from .contracts import canonical
from .transport import CloudTransport

REQUIRED = ('MONGODB_URI', 'CLOUDFLARE_R2_ACCOUNT_ID', 'CLOUDFLARE_R2_ACCESS_KEY_ID', 'CLOUDFLARE_R2_SECRET_ACCESS_KEY', 'CLOUDFLARE_R2_BUCKET')


class DirectTransport(CloudTransport):
    def __init__(self):
        self.values = {key: os.getenv(key, '') for key in REQUIRED}
        self.database = (os.getenv('MONGODB_DATABASE') or 'story_studio')
        self.workspace = (os.getenv('FLOW_CLOUD_WORKSPACE') or 'personal')
        self.quota = int((os.getenv('FLOW_CLOUD_PROJECT_QUOTA_BYTES') or str(4*1024**3)))
        # The logical endpoint identifies the storage destination, excluding usernames,
        # passwords and API keys. Credential rotation does not change project associations.
        raw_uri = self.values['MONGODB_URI']
        # A raw reserved character in URI credentials must not alter the target identity.
        if '@' in raw_uri:
            scheme, _, remainder = raw_uri.partition('://')
            raw_uri = scheme+'://'+remainder.rsplit('@', 1)[-1]
        uri = urlsplit(raw_uri)
        target = {'mongo': uri.netloc.rsplit('@', 1)[-1].lower(), 'database': self.database,
            'r2': self.values['CLOUDFLARE_R2_ACCOUNT_ID'], 'bucket': self.values['CLOUDFLARE_R2_BUCKET']}
        fingerprint = hashlib.sha256(canonical(target)).hexdigest()[:32]
        super().__init__('https://direct-'+fingerprint+'.story-studio.invalid', secrets.token_urlsafe(48))
        self.http = None
        self.metadata = self.objects = None
        self.ready = False
        self.start_lock = asyncio.Lock()

    @property
    def configured(self):
        return all(self.values.values())

    async def initialize(self):
        if self.ready:
            return
        async with self.start_lock:
            if self.ready:
                return
            if not self.configured:
                missing = ', '.join(key for key, value in self.values.items() if not value)
                raise ServiceError('Fill these backend .env values for direct cloud sync: '+missing+'.', 503)
            from .coordinator import create_cloud_app
            from .providers import MongoMetadata, R2Objects
            metadata = MongoMetadata(self.values['MONGODB_URI'], self.database, self.quota)
            objects = R2Objects(self.values['CLOUDFLARE_R2_ACCOUNT_ID'], self.values['CLOUDFLARE_R2_ACCESS_KEY_ID'],
                self.values['CLOUDFLARE_R2_SECRET_ACCESS_KEY'], self.values['CLOUDFLARE_R2_BUCKET'])
            try:
                await metadata.initialize()
                await objects.initialize()
            except Exception:
                await metadata.close(); await objects.close()
                raise ServiceError('Could not connect to MongoDB or R2. Check the backend .env and provider network permissions; local files are unchanged.', 503)
            accounts = {hashlib.sha256(self.token.encode()).hexdigest(): self.workspace}
            app = create_cloud_app(metadata, objects, accounts)
            self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), follow_redirects=False)
            self.metadata, self.objects, self.ready = metadata, objects, True

    async def request(self, method, path, **kwargs):
        await self.initialize()
        return await super().request(method, path, **kwargs)

    async def close(self):
        await super().close()
        if self.ready:
            await self.metadata.close(); await self.objects.close()
            self.ready = False
