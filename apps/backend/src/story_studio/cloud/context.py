"""Authenticated encrypted MongoDB context envelopes with bounded decoding."""
import base64
import json
import zlib

from ..storage import ServiceError
from .contracts import canonical, sha

MAX_RAW = 8*1024*1024
MAX_PACKED = 384*1024


async def encode(codec, key, project, context):
    raw = canonical(context)
    if len(raw) > MAX_RAW:
        raise ServiceError('Project context exceeds 8 MiB. Existing cloud revision and local files are retained.')
    compressed = zlib.compress(raw, 9)
    if len(compressed) > MAX_PACKED:
        raise ServiceError('Compressed project context exceeds its MongoDB envelope limit.')
    cipher = await codec.transform('seal', key, compressed, project, '__mongo_context__', 0)
    return {'format': 1, 'encoding': 'zlib-json-aesgcm-v1', 'bytes': len(raw), 'sha256': sha(raw),
        'cipher': base64.b64encode(cipher).decode()}


async def decode(codec, key, project, envelope):
    try:
        if envelope.get('format') != 1 or envelope.get('encoding') != 'zlib-json-aesgcm-v1' or type(envelope.get('bytes')) is not int or not 0 < envelope['bytes'] <= MAX_RAW or len(envelope.get('cipher', '')) > 524400:
            raise ValueError()
        cipher = base64.b64decode(envelope['cipher'], validate=True)
        if len(cipher) > MAX_PACKED+28:
            raise ValueError()
        compressed = await codec.transform('open', key, cipher, project, '__mongo_context__', 0)
        decompressor = zlib.decompressobj()
        raw = decompressor.decompress(compressed, MAX_RAW+1)
        if not decompressor.eof or decompressor.unconsumed_tail or decompressor.unused_data or len(raw) != envelope['bytes'] or sha(raw) != envelope['sha256']:
            raise ValueError()
        context = json.loads(raw)
        if context.get('format') != 1 or context.get('state', {}).get('id') != context.get('project') or not isinstance(context.get('prompts'), dict):
            raise ValueError()
        return context
    except (ValueError, KeyError, TypeError, AttributeError, zlib.error):
        raise ServiceError('MongoDB project context failed verification. Local files were not overwritten.')
