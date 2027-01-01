import asyncio
import base64
import os

import json
import secrets
from ..storage import ServiceError
from ..storage import REPOSITORY


class CloudCodec:
    def __init__(self, root):
        self.process = self.reader = None
        self.pending = {}
        self.start_lock = asyncio.Lock()

    async def read_responses(self, process):
        try:
            async for line in process.stdout:
                result = json.loads(line)
                future = self.pending.pop(result.get('id'), None)
                if future and not future.done():
                    if 'error' in result:
                        future.set_exception(ServiceError(result['error'], result.get('status', 400)))
                    else:
                        future.set_result(result.get('result'))
        finally:
            for future in self.pending.values():
                if not future.done():
                    future.set_exception(ServiceError('Cloud encryption worker disconnected.', 503))
            self.pending.clear()

    async def call(self, action, *args):
        await self.start()
        identity = secrets.token_hex(16)
        future = asyncio.get_running_loop().create_future()
        self.pending[identity] = future
        try:
            encoded = [{'key_base64': base64.b64encode(arg).decode()} if isinstance(arg, bytes) else arg for arg in args]
            self.process.stdin.write((json.dumps({'id': identity, 'action': action, 'args': encoded})+'\n').encode())
            await self.process.stdin.drain()
            return await future
        finally:
            self.pending.pop(identity, None)

    async def close(self):
        if self.process and self.process.returncode is None:
            self.process.terminate()
            await self.process.wait()
        if self.reader:
            await self.reader

    async def start(self):
        async with self.start_lock:
            if self.process and self.process.returncode is None:
                return
            self.process = await asyncio.create_subprocess_exec('node', str(REPOSITORY / 'companion/cloud-codec.js'),
                env=os.environ.copy(), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
                limit=16*1024*1024)
            self.reader = asyncio.create_task(self.read_responses(self.process))

    async def transform(self, action, key, data, cloud_id, name, index):
        encoded = await self.call(action, key, data, f'flow-studio-r2-v1:{cloud_id}:{name}:{index}')
        return base64.b64decode(encoded, validate=True)
