"""Report required variable names without printing credentials or uploading project data."""
import argparse
import asyncio
import json
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'apps/backend/src'))
from dotenv import load_dotenv
load_dotenv(ROOT/'.env', override=False)

parser = argparse.ArgumentParser()
parser.add_argument('--role', choices=['device', 'coordinator'], default='device')
parser.add_argument('--connect', action='store_true', help='Check configured providers; uploads no project files.')
args = parser.parse_args()
mode = os.getenv('FLOW_CLOUD_MODE', 'direct').lower()
cloud_names = ['MONGODB_URI', 'CLOUDFLARE_R2_ACCOUNT_ID', 'CLOUDFLARE_R2_ACCESS_KEY_ID', 'CLOUDFLARE_R2_SECRET_ACCESS_KEY', 'CLOUDFLARE_R2_BUCKET']
required = cloud_names if mode == 'direct' or args.role == 'coordinator' else ['FLOW_CLOUD_URL', 'FLOW_CLOUD_TOKEN']
if args.role == 'coordinator':
    required += ['FLOW_CLOUD_SERVER_TOKEN']
missing = [name for name in required if not os.getenv(name)]
result = {'role': args.role, 'mode': mode, 'ready': not missing, 'missing': missing}
if not missing and args.connect:
    async def verify():
        if mode == 'direct' or args.role == 'coordinator':
            from story_studio.cloud.direct import DirectTransport
            transport = DirectTransport()
        else:
            from story_studio.cloud.transport import CloudTransport
            transport = CloudTransport()
        try:
            await transport.json('GET', '/status')
            result['connection'] = 'verified'
        except Exception:
            result.update(ready=False, connection='failed; check credentials, TLS and provider network permissions')
        finally:
            await transport.close()
    asyncio.run(verify())
print(json.dumps(result, indent=2))
sys.exit(0 if result['ready'] else 2)
