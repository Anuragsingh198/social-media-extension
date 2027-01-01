import os
from urllib.parse import urlparse

import httpx

from ..storage import ServiceError


class CloudTransport:
    def __init__(self, endpoint=None, token=None, http=None):
        self.endpoint = (endpoint if endpoint is not None else os.getenv('FLOW_CLOUD_URL', '')).rstrip('/')
        self.token = token if token is not None else os.getenv('FLOW_CLOUD_TOKEN', '')
        self.http = http
        self.owns_http = http is None
        if self.endpoint:
            url = urlparse(self.endpoint)
            if url.scheme != 'https' or not url.hostname or url.username or url.password or url.query or url.fragment or url.path not in ('', '/'):
                raise ServiceError('FLOW_CLOUD_URL must be an HTTPS coordinator origin without credentials or a path.')

    @property
    def configured(self):
        return bool(self.endpoint and len(self.token) >= 32)

    async def request(self, method, path, **kwargs):
        if not self.configured:
            raise ServiceError('Set FLOW_CLOUD_URL and FLOW_CLOUD_TOKEN in the companion .env file, then restart it.', 503)
        if self.http is None:
            self.http = httpx.AsyncClient(timeout=httpx.Timeout(120, connect=15), follow_redirects=False)
        try:
            response = await self.http.request(method, self.endpoint+'/c1'+path, headers={
                'Authorization': 'Bearer '+self.token, **kwargs.pop('headers', {})}, **kwargs)
        except httpx.HTTPError:
            raise ServiceError('Cloud connection unavailable. Local files and pending uploads are retained.', 503)
        if not response.is_success:
            # Provider exception strings and URLs can contain credentials. Only our coordinator's
            # intentionally limited error envelope is returned, never arbitrary upstream bodies.
            message = 'Cloud operation failed. Local work is retained.'
            try:
                if response.headers.get('content-type', '').startswith('application/json'):
                    candidate = response.json().get('error')
                    if isinstance(candidate, str) and len(candidate) < 1000 and '://' not in candidate:
                        message = candidate
            except (ValueError, AttributeError):
                pass
            raise ServiceError(message, response.status_code)
        return response

    async def json(self, method, path, data=None):
        return (await self.request(method, path, **({'json': data} if data is not None else {}))).json()

    async def close(self):
        if self.http and self.owns_http:
            await self.http.aclose()
