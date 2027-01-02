import hashlib
import json
import re
import uuid
from typing import Protocol

from ..storage import ServiceError, valid_id

BLOCK = 8*1024*1024
MAX_FILES = 20000
MAX_OBJECTS = 4096


def canonical(data):
    return json.dumps(data, ensure_ascii=True, sort_keys=True, separators=(',', ':')).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def cloud_id(value):
    try:
        if not isinstance(value, str) or str(uuid.UUID(value)) != value:
            raise ValueError()
    except (ValueError, TypeError, AttributeError):
        raise ServiceError('Invalid cloud project ID.')
    return value


def digest(value):
    if not isinstance(value, str) or not re.fullmatch('[a-f0-9]{64}', value):
        raise ServiceError('Invalid object checksum.')
    return value


def validate_snapshot(value):
    if not isinstance(value, dict) or value.get('format') != 1:
        raise ServiceError('Unsupported cloud snapshot.')
    parts = value.get('manifest', {}).get('parts')
    refs = value.get('objects')
    if not isinstance(parts, list) or not 0 < len(parts) < 64 or not isinstance(refs, dict) or not 0 < len(refs) <= MAX_OBJECTS:
        raise ServiceError('Invalid cloud object manifest.')
    for key, size in refs.items():
        digest(key)
        if not isinstance(size, int) or not 28 <= size <= BLOCK+28:
            raise ServiceError('Invalid encrypted object size.')
    for part in parts:
        if part.get('digest') not in refs or refs[part['digest']] != part.get('bytes'):
            raise ServiceError('Manifest references an unregistered object.')
    if 'context' in value:
        import base64
        envelope = value['context']
        try:
            if envelope.get('format') != 1 or envelope.get('encoding') != 'zlib-json-aesgcm-v1' or type(envelope.get('bytes')) is not int or not 0 < envelope['bytes'] <= 8*1024*1024:
                raise ValueError()
            digest(envelope['sha256'])
            if not isinstance(envelope['cipher'], str) or len(envelope['cipher']) > 524400:
                raise ValueError()
            if not 28 <= len(base64.b64decode(envelope['cipher'], validate=True)) <= 384*1024+28:
                raise ValueError()
        except (KeyError, TypeError, ValueError, AttributeError):
            raise ServiceError('Invalid encrypted project context.')
    if len(canonical(value)) > 1024*1024:
        raise ServiceError('Cloud snapshot metadata is too large.')
    return value


class MetadataStore(Protocol):
    async def get(self, account, project): ...
    async def create(self, account, project, local_id, title, salt): ...
    async def acquire(self, account, project, device, request, revision): ...
    async def renew(self, account, project, lease, epoch): ...
    async def commit(self, account, project, lease, epoch, base, operation, snapshot): ...


class ObjectStore(Protocol):
    async def put(self, key: str, data: bytes): ...
    async def get(self, key: str) -> bytes: ...
