import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI, Request
from starlette.responses import FileResponse, JSONResponse, Response

from .service import CompanionService
from .storage import PROTOCOL, REPOSITORY, ServiceError, atomic, js_length, valid_id


async def body(request, limit=256*1024*1024):
    parts, size = [], 0
    async for part in request.stream():
        size += len(part)
        if size > limit:
            raise ServiceError("Request too large.")
        parts.append(part)
    return b"".join(parts)


async def payload(request):
    try:
        data = json.loads(await body(request, 4*1024*1024))
        if not isinstance(data, dict):
            raise ValueError()
        return data
    except (ValueError, UnicodeError):
        raise ServiceError("Invalid JSON request.")


def create_app(root=None, announce=False):
    service = CompanionService(root or os.getenv("FLOW_STUDIO_HOME") or REPOSITORY / "youtube-automation")
    @asynccontextmanager
    async def lifespan(app):
        service.initialize()
        if announce:
            print(f"Storage: {service.files.root}\nPairing token: {service.token}", flush=True)
        service.workflows.task = asyncio.create_task(service.workflows.loop())
        service.http = httpx.AsyncClient(timeout=httpx.Timeout(600, connect=15), follow_redirects=False)
        try:
            yield
        finally:
            await service.close()
            await service.http.aclose()
    app = FastAPI(title="Story Studio local companion", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.service = service

    async def cloud_write_request(request, call_next):
        project, key, local_lease, delegated = None, None, None, False
        path = request.url.path
        if request.method == "PUT":
            match = re.fullmatch(r"/v1/file/projects/([^/]+)/(.+)", path)
            project = match[1] if match else None
        elif request.method == "POST" and (path.startswith("/v1/refinement/") and not path.endswith("/list") or path in ("/v1/import-download", "/v1/import-visual-download", "/v1/fit-narration", "/v1/normalize-audio", "/v1/claude", "/v1/tts", "/v1/render", "/v1/profiles/configure", "/v1/profiles/route", "/v1/profiles/acknowledge", "/v1/settings/save", "/v1/prompts/edit", "/v1/prompts/activate", "/v1/prompts/default", "/v1/prompts/archive")):
            try:
                data = json.loads(await request.body())
                project = data.get("project")
            except (ValueError, AttributeError):
                pass
        if not project or not service.cloud.linked(project):
            return await call_next(request)
        session, lease = credentials(request)
        key = service.authorize(project, session, lease)
        try:
            if service.access.active(project):
                service.access.check_write(project, lease)
                await service.cloud.guard(project)
            else:
                if lease:
                    service.access.check_write(project, lease)
                local_lease = service.access.acquire(project, "Cloud write")
                await service.cloud.acquire(project)
                # Only the authenticated local request receives this temporary lease.
                request.scope['headers'] = [(k,v) for k,v in request.scope['headers'] if k.lower() != b'x-project-lease']+[(b'x-project-lease', local_lease.encode())]
            response = await call_next(request)
            checkpoint = path.endswith('/project-state.json')
            if response.status_code < 300 and (local_lease or checkpoint):
                raw = b''.join([part async for part in response.body_iterator])
                result = json.loads(raw)
                job = service.cloud.start_job('sync', project=project, key=key, local_lease=local_lease)
                delegated = True
                result.update(cloudJob=job['id'], cloudProject=project)
                return JSONResponse(result, status_code=response.status_code)
            return response
        finally:
            if local_lease and not delegated:
                try:
                    await service.cloud.release(project)
                finally:
                    service.access.release(project, local_lease)

    @app.middleware("http")
    async def authorize_request(request, call_next):
        origin = request.headers.get("origin")
        try:
            if origin and not re.fullmatch(r"chrome-extension://[a-p]{32}", origin):
                raise ServiceError("Origin denied.", 403)
            if request.method == "OPTIONS":
                response = Response(status_code=204)
            else:
                given = request.headers.get("x-flow-token", "").encode()
                if not hmac.compare_digest(given, service.token.encode()):
                    raise ServiceError("Invalid companion token.", 401)
                response = await cloud_write_request(request, call_next)
        except Exception as error:
            status = error.status if isinstance(error, ServiceError) else 404 if isinstance(error, FileNotFoundError) else 400
            response = JSONResponse({"error": str(error)}, status_code=status)
        response.headers["X-Flow-Studio-Protocol"] = PROTOCOL
        response.headers["Access-Control-Expose-Headers"] = "X-Flow-Studio-Protocol"
        response.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Flow-Token, X-Project-Session, X-Project-Lease"
        response.headers["Access-Control-Allow-Methods"] = "GET, HEAD, PUT, POST, OPTIONS"
        response.headers["Cache-Control"] = "no-store"
        response.headers["Vary"] = "Origin"
        if origin and re.fullmatch(r"chrome-extension://[a-p]{32}", origin):
            response.headers["Access-Control-Allow-Origin"] = origin
        return response

    def credentials(request):
        return request.headers.get("x-project-session", ""), request.headers.get("x-project-lease", "")

    def authorize(request, project, write=False):
        session, lease = credentials(request)
        return service.authorize(project, session, lease, write)

    @app.get("/v1/health")
    async def health():
        return {"ok": True, "ffmpeg": await service.media.health(), "elevenLabsApi": bool(os.getenv("ELEVENLABS_API_KEY")),
            "claudeApi": bool(os.getenv("ANTHROPIC_API_KEY") and os.getenv("ANTHROPIC_MODEL")), "backendWorkflows": True, "cloudSync": True, "storageBrowser": True, "contextAuthority": True, "promptVersions": True, "narrationTiming": True, "promptRefinement": True,"profileManagement":True,"mediaHealthError":service.media._health_error}

    @app.post('/v1/context/load')
    async def context_load(request: Request):
        data = await payload(request)
        project = data.get('project')
        key = authorize(request, project)
        result = await service.cloud.load_context(project, key)
        # Access records and encryption material never leave the backend.
        return {'project': project, 'source': result['source'], 'revision': result['revision']}

    @app.post('/v1/profiles/{action}')
    async def profile_action(request: Request, action: str):
        data=await payload(request)
        if action=='heartbeat':return service.profiles.heartbeat(data)
        project=data.get('project');authorize(request,project,action in ('configure','route','acknowledge'))
        if action=='list':return service.profiles.public(project)
        if action=='assign':return await service.workflows.reassign(project,data.get('profileId'))
        if action not in ('configure','route','acknowledge'):raise ServiceError('Unknown profile action.',404)
        active=service.access.active(project)
        if service.workflows.public(project)['active'] or active and active['owner']!='Cloud write':raise ServiceError('Stop production before changing profile routing or availability.',409)
        return getattr(service.profiles,action)(project,data)

    @app.post('/v1/settings/{action}')
    async def project_settings(request: Request, action: str):
        from . import settings
        data=await payload(request);project=data.get('project')
        key=authorize(request,project,action=='save')
        if action=='load':
            await service.cloud.load_context(project,key)
            return settings.inspect(json.loads(service.repository.checkpoint(project)))
        if action!='save':raise ServiceError('Unknown settings action.',404)
        if data.get('cloudRequired') and not service.cloud.linked(project):raise ServiceError('This project must be linked to cloud storage before saving here.',409)
        active=service.access.active(project)
        if service.workflows.public(project)['active'] or active and active['owner']!='Cloud write':
            raise ServiceError('Stop production before editing project settings.',409)
        return settings.patch(service,project,{**data,'lease':credentials(request)[1]})

    @app.post('/v1/prompts/{action}')
    async def project_prompts(request: Request, action: str):
        from .storage_browser import redact
        data = await payload(request)
        project = data.get('project')
        key = authorize(request, project, action != 'list')
        if action == 'list':
            result = await service.cloud.load_context(project, key)
            return {'project': project, 'source': result['source'], 'revision': result['revision'],
                'registry': redact(service.context.import_prompts(project,persist=False))}
        if action not in ('edit', 'activate', 'default', 'archive'):
            raise ServiceError('Unknown prompt action.', 404)
        if data.get('cloudRequired') and not service.cloud.linked(project):raise ServiceError('This project must be linked to cloud storage before saving here.',409)
        # The middleware may hold a temporary write lease; a running workflow may not edit prompts.
        if service.workflows.public(project)['active']:
            raise ServiceError('Stop the project before changing prompts.', 409)
        active = service.access.active(project)
        if active and active['owner'] != 'Cloud write':
            raise ServiceError('Stop the project before changing prompts.', 409)
        name = service.context.valid_name(data.get('name'))
        if 'expected' not in data:
            raise ServiceError('Load the current prompt version before changing it.', 409)
        if action == 'edit':
            result = service.context.edit(project, name, data.get('content'), data['expected'])
        elif action == 'activate':
            result = service.context.activate(project, name, data.get('version'), data['expected'])
        elif action == 'default':
            registry = service.context.import_prompts(project)
            if name not in registry['defaults']:
                raise ServiceError('This prompt has no saved default.', 404)
            result = service.context.edit(project, name, registry['defaults'][name], data['expected'], 'restore-default')
        else:
            registry = service.context.import_prompts(project)
            if registry['prompts'].get(name, {}).get('active') != data['expected']:
                raise ServiceError('Prompt changed. Refresh before archiving.', 409)
            result = service.context.archive(project, name)
        return {'project': project, 'result': result}

    @app.post('/v1/refinement/{action}')
    async def scene_refinement(request: Request, action: str):
        from .refinements import Refinements
        data=await payload(request);project=data.get('project')
        authorize(request,project,action!='list')
        repair=Refinements(service)
        if action=='list':
            key=authorize(request,project)
            await service.cloud.load_context(project,key)
            state=repair.state(project)
            from .storage_browser import redact
            return {'project':project,'config':repair.config(state),'tasks':redact(state.get('video',{})),'history':redact(repair.load(project))}
        if action not in ('record','prepare','finish','apply','edit','request','configure','regenerate'):
            raise ServiceError('Unknown scene repair action.',404)
        active=service.access.active(project)
        if action in ('edit','request','configure','regenerate') and (service.workflows.public(project)['active'] or active and active['owner']!='Cloud write'):
            raise ServiceError('Stop the workflow before editing scene recovery settings.',409)
        item=data.get('item')
        if action=='configure':
            config=data.get('config',{})
            if not isinstance(config,dict) or type(config.get('autoEnabled')) is not bool or type(config.get('continueIndependent')) is not bool or type(config.get('maxAttempts')) is not int or not 0<=config['maxAttempts']<=5:
                raise ServiceError('Choose a repair limit from 0 to 5 and explicit on/off settings.')
            state=repair.state(project);state.setdefault('settings',{})['promptRefinement']={k:config[k] for k in ('autoEnabled','maxAttempts','continueIndependent')}
            service.context.import_prompts(project)
            repair.checkpoint(project,state)
            return {'config':repair.config(state)}
        if not valid_id(item):raise ServiceError('Invalid scene item.')
        if action=='regenerate':return repair.regenerate(project,item,data.get('expectedFile'))
        if action=='record':return repair.record(project,item)
        if action=='prepare':return repair.prepare(project,item)
        if action=='finish':return repair.finish(project,item,data.get('operation'),data.get('response'))
        if action=='apply':return repair.apply(project,item,data.get('version'))
        if action=='edit':return repair.edit(project,item,data.get('prompt'))
        state,entry,_=repair.eligible(project,item)
        entry['repairRequested']=True;state['status']='paused';repair.checkpoint(project,state)
        return {'queued':True,'message':'Run/resume will ask Claude to repair this format error.'}

    @app.post("/v1/workflow/{action}")
    async def workflow_action(request: Request, action: str):
        data = await payload(request)
        project = data.get("project")
        key = authorize(request, project)
        workflows = service.workflows
        if action == "validate":
            run = workflows.get(project)
            if data.get("command"):
                if not run or run["status"] not in ("running", "pausing", "stopping", "handing-off") or run.get("command") != data["command"]:
                    raise ServiceError("Stale browser callback. Saved work was left untouched.", 409)
                context = workflows.owned(run)
                command = workflows.command(data["command"])
                if credentials(request)[1] != context["lease"] or command["status"] != "claimed":
                    raise ServiceError("Browser command ownership changed.", 409)
            elif run and run["status"] in ("running", "pausing", "stopping", "handing-off"):
                raise ServiceError("This callback has no workflow command. Refresh the service tab and resume.", 409)
            return {"ok": True}
        if action == "provider-start":
            authorize(request, project, True)
            route = data.get("route")
            if route not in ("claude", "tts") or not isinstance(data.get("data"), dict) or data["data"].get("project") != project:
                raise ServiceError("Invalid provider operation.")
            generator = generate_claude if route == "claude" else generate_tts
            return workflows.start_provider(project, data.get("command"), data.get("operation"), credentials(request)[1], data["data"], generator)
        if action == "provider-status":
            return workflows.provider_status(project, data.get("command"), data.get("operation"))
        if action == "status":
            return workflows.public(project)
        if action == "start":
            return await workflows.start(project, data.get("executor"), credentials(request)[0], key, bool(data.get("allowOffline")))
        if action in ("pause", "stop", "handoff"):
            if data.get("force") and data.get("confirm") != project:
                raise ServiceError("Confirm the project ID before forcing a handoff.")
            return await workflows.control(project, action, bool(data.get("force")))
        if action == "claim":
            return await workflows.claim(project, data.get("executor"), credentials(request)[0])
        if action == "heartbeat":
            return workflows.heartbeat(project, data.get("executor"), data.get("command"), data.get("message"),data.get("phase"))
        if action == "complete":
            return await workflows.complete(project, data.get("executor"), data.get("command"), data.get("ok") is True, data.get("result"), data.get("error"),data.get("errorCode"))
        raise ServiceError("Unknown workflow action.", 404)

    @app.post('/v1/storage/inspect')
    async def storage_inspect(request: Request):
        from .storage_browser import StorageBrowser
        data = await payload(request)
        project = data.get('project')
        key = authorize(request, project)
        if data.get('location') not in ('local', 'cloud'):
            raise ServiceError('Choose local or cloud storage.')
        return await StorageBrowser(service).inspect(project, key, data['location'])

    @app.post('/v1/storage/cloud-file')
    async def storage_file(request: Request):
        from .storage_browser import StorageBrowser
        data = await payload(request)
        project = data.get('project')
        key = authorize(request, project)
        content = await StorageBrowser(service).cloud_file(project, key, data.get('path'), data.get('revision'))
        return Response(content, media_type='application/octet-stream')

    @app.post('/v1/storage/sync-all')
    async def sync_all(request: Request):
        data = await payload(request)
        entries = data.get('projects')
        if not isinstance(entries, list) or not 0 < len(entries) <= 100:
            raise ServiceError('Choose up to 100 unlocked projects.')
        projects, seen = [], set()
        for entry in entries:
            project = entry.get('id')
            if not valid_id(project) or project in seen:
                raise ServiceError('Invalid or duplicate project.')
            seen.add(project)
            key = service.authorize(project, entry.get('session', ''))
            if not key:
                raise ServiceError('Protect and unlock each project before Sync All.', 403)
            projects.append((project, key))
        return service.cloud.start_bulk(projects)

    @app.post('/v1/cloud/{action}')
    async def cloud_action(request: Request, action: str):
        data = await payload(request)
        project = data.get('id')
        cloud = service.cloud
        if action == 'status':
            if project:
                authorize(request, project)
            result = await cloud.status(project)
            if cloud.transport.configured:
                result['account'] = await cloud.identity()
            return result
        if action == 'list':
            return await cloud.transport.json('GET', '/projects')
        if action in ('link', 'sync'):
            key = authorize(request, project)
            if service.access.active(project) or project in service.access.reservations:
                raise ServiceError('Stop the project before a manual cloud transfer.', 409)
            if not key:
                raise ServiceError('Protect and unlock the project before cloud sync.', 403)
            return cloud.start_job(action, project=project, key=key)
        if action in ('restore', 'refresh'):
            if action == 'refresh':
                authorize(request, project)
            return cloud.start_job(action, project=project, cloud=data.get('cloudId'), password=data.get('password'))
        raise ServiceError('Unknown cloud action.', 404)

    @app.get('/v1/cloud/jobs/{identity}')
    async def cloud_job(request: Request, identity: str):
        job = service.cloud.store.job(identity)
        if not job:
            raise ServiceError('Unknown cloud transfer.', 404)
        if job.get('project'):
            authorize(request, job['project'])
        # Restore requires a project password and does not expose a local unlock session.
        return job

    @app.get("/v1/projects")
    async def projects():
        return sorted(p.name for p in (service.files.root / "projects").iterdir() if not p.is_symlink() and p.is_dir() and valid_id(p.name))

    @app.get("/v1/list")
    async def inventory(request: Request):
        prefix = request.query_params.get("prefix", "")
        match = re.match(r"^projects/([a-zA-Z0-9][a-zA-Z0-9_-]{0,79})(?:/|$)", prefix)
        if match:
            authorize(request, match[1])
        return service.files.inventory(prefix)

    @app.get("/v1/catalog/{project}")
    async def project_catalog(request: Request, project: str):
        authorize(request, project)
        return service.repository.catalog(project)

    @app.api_route("/v1/file/{relative:path}", methods=["GET", "HEAD", "PUT"])
    async def file(request: Request, relative: str):
        target = service.files.safe_file(relative)
        if relative.startswith("config/"):
            raise ServiceError("Protected file.")
        match = re.match(r"^projects/([^/]+)/", relative)
        project = match[1] if match else None
        if project:
            authorize(request, project, request.method == "PUT")
        if request.method == "PUT":
            data = await body(request)
            return service.write(project, credentials(request)[1], relative, data) if project else service.files.write(relative, data)
        if project and relative == f"projects/{project}/project-state.json":
            service.repository.checkpoint(project)
        if not target.is_file():
            raise ServiceError("File not found.", 404)
        if request.method == "HEAD":
            return Response(headers={"Content-Length": str(target.stat().st_size)}, media_type="application/octet-stream")
        return FileResponse(target, media_type="application/octet-stream")

    @app.post("/v1/access/{action}")
    async def access_action(request: Request, action: str):
        data = await payload(request)
        project = data.get("id")
        if not valid_id(project):
            raise ServiceError("Invalid project ID.")
        access = service.access
        session, lease = credentials(request)
        if action == "status":
            protected, authorized = bool(access.record(project)), True
            try:
                access.authorize(project, session)
            except ServiceError:
                authorized = False
            return {"protected": protected, "authorized": authorized}
        if action in ("create", "protect"):
            if project in access.reservations:
                raise ServiceError("Project is reserved by an active transfer.", 409)
            if action == "protect":
                access.check_write(project, lease)
            result = await access.create(project, data.get("password"), action == "protect")
            if action == "protect":
                try:
                    service.isolate_memory(project)
                except Exception as error:
                    result["warning"] = "Legacy shared memory could not be isolated: "+str(error)
            return result
        if action == "unlock":
            return await access.unlock(project, data.get("password"))
        key = authorize(request, project)
        if action == "lock":
            if access.active(project) or project in access.reservations:
                raise ServiceError("Pause the running project before locking it.", 409)
            access.lock(project, session)
            return {"ok": True}
        if action == "lease":
            return await service.acquire_lease(project, key, bool(data.get("allowOffline")))
        if action in ("renew", "keepalive"):
            access.renew(project, lease)
            if action == "keepalive":
                return {"ok": True}
            active = access.active(project)
            return {"ok": True, "pauseRequested": bool(active.get("pauseRequested")), "stopRequested": bool(active.get("stopRequested"))}
        if action == "release":
            access.begin_release(project, lease)
            if project in access.reservations:
                raise ServiceError("Project sync is already in progress.", 409)
            access.reservations.add(project)
            try:
                await service.wait_renders(project)
                await service.finish_sync(project, key)
            except Exception as error:
                service.sync_errors[project] = str(error)
                raise
            finally:
                access.release(project, lease)
                access.reservations.discard(project)
            return {"ok": True}
        if action == "monitor":
            active = access.active(project)
            if active:
                return {"active": True, "owner": active["owner"], "expires": active["expires"], "remote": False}
            return {"active": False, "remote": False}
        if action == "takeover" and service.workflows.public(project)["active"]:
            if data.get("force") and data.get("confirm") != project:
                raise ServiceError("Confirm the project ID before force releasing.")
            result = await service.workflows.control(project, "handoff", bool(data.get("force")))
            return {"ready": not result["active"], "waiting": result["active"]}
        if action == "takeover":
            active = access.active(project)
            if active and not data.get("force"):
                active["stopRequested"] = True
                return {"ready": False, "waiting": True, "owner": active["owner"]}
            if data.get("force") and data.get("confirm") != project:
                raise ServiceError("Confirm the project ID before force releasing.")
            if project in access.reservations:
                return {"ready": False, "waiting": True}
            access.reservations.add(project)
            try:
                if active:
                    access.release(project, active["token"])
                await service.wait_renders(project)
                await service.finish_sync(project, key)
                return {"ready": True}
            finally:
                access.reservations.discard(project)
        if action == "pause" and service.workflows.public(project)["active"]:
            await service.workflows.control(project, "pause")
            return {"requested": True}
        if action == "pause":
            active = access.active(project)
            if active:
                active["pauseRequested"] = True
                return {"requested": True, "owner": active["owner"]}
            return {"requested": False}
        return JSONResponse({"error": "Unknown access action."}, status_code=404)

    @app.post('/v1/import-download')
    async def import_download(request: Request):
        data = await payload(request)
        project, base, source = data.get('project'), data.get('base'), data.get('source')
        authorize(request, project, True)
        if not valid_id(base) or not isinstance(source, str) or not Path(source).is_absolute():
            raise ServiceError('Invalid download import.')
        downloads = Path(os.getenv('FLOW_STUDIO_DOWNLOADS') or Path.home()/'Downloads').resolve()
        real = Path(source).resolve()
        if not real.is_relative_to(downloads) or real == downloads:
            raise ServiceError('Download must be inside the local Downloads folder.')
        if real.suffix.lower() not in ('.mp3', '.wav', '.m4a', '.ogg', '.webm') or not real.is_file() or not 0 < real.stat().st_size <= 256*1024*1024:
            raise ServiceError('Invalid audio download.')
        file = 'audio/'+base+real.suffix.lower()
        service.write(project, credentials(request)[1], 'projects/'+project+'/'+file, real.read_bytes())
        info = await service.media.probe(service.files.safe_file('projects/'+project+'/'+file))
        if 'audio' not in info['streams']:
            raise ServiceError('Downloaded file has no audio stream.')
        return {'file': file, **info}

    @app.post('/v1/import-visual-download')
    async def import_visual_download(request: Request):
        data = await payload(request)
        project, base, source = data.get('project'), data.get('base'), data.get('source')
        authorize(request, project, True)
        if not isinstance(base, str) or not re.fullmatch('[a-zA-Z0-9_-]{1,160}', base) or not isinstance(source, str) or not Path(source).is_absolute():
            raise ServiceError('Invalid video download import.')
        downloads = Path(os.getenv('FLOW_STUDIO_DOWNLOADS') or Path.home()/'Downloads').resolve()
        real = Path(source).resolve()
        if not real.is_relative_to(downloads) or real == downloads:
            raise ServiceError('Video download must be inside the local Downloads folder.')
        if real.suffix.lower() not in ('.mp4', '.webm', '.mov') or not real.is_file() or not 0 < real.stat().st_size <= 256*1024*1024:
            raise ServiceError('Invalid video download.')
        info = await service.media.probe(real)
        if 'video' not in info['streams']:
            raise ServiceError('Downloaded file has no video stream.')
        authorize(request, project, True)
        raw = real.read_bytes()
        file = 'videos/'+base+real.suffix.lower()
        path = service.files.safe_file('projects/'+project+'/'+file)
        if path.exists() and path.read_bytes() != raw:
            raise ServiceError('A different video already exists for this attempt. Both files were retained.', 409)
        if not path.exists():
            service.write(project, credentials(request)[1], 'projects/'+project+'/'+file, raw)
        return {'file': file, **info}

    @app.post('/v1/normalize-audio')
    async def normalize_audio(request: Request):
        data = await payload(request)
        project = data.get('project')
        authorize(request, project, True)
        return await service.media.normalize(project, data.get('file'), lambda path, content: service.write(project, credentials(request)[1], path, content))

    @app.post('/v1/fit-narration')
    async def fit_audio(request: Request):
        from .narration_timing import fit_narration
        data = await payload(request)
        project = data.get('project')
        authorize(request, project, True)
        async def guard():
            authorize(request, project, True)
            if service.cloud.linked(project):
                await service.cloud.guard(project, force=True)
        return await fit_narration(service, project, data.get('sources'), guard)

    @app.post('/v1/probe')
    async def probe(request: Request):
        data = await payload(request)
        project = data.get('project')
        authorize(request, project)
        return await service.media.probe(service.files.safe_file('projects/'+project+'/'+data.get('file', '')))

    async def provider_post(url, **kwargs):
        try:
            return await service.http.post(url, **kwargs)
        except httpx.HTTPError:
            raise ServiceError("Provider request may have been submitted. Review its saved output before retrying.", 502)

    @app.post("/v1/claude")
    async def claude(request: Request):
        data = await payload(request)
        project = data.get("project")
        authorize(request, project, True)
        return await generate_claude(data, project, credentials(request)[1])

    async def generate_claude(data, project, lease):
        key, model = os.getenv("ANTHROPIC_API_KEY"), os.getenv("ANTHROPIC_MODEL")
        if not key or not model:
            raise ServiceError("Configure ANTHROPIC_API_KEY and ANTHROPIC_MODEL.")
        if not isinstance(data.get("prompt"), str) or not data["prompt"]:
            raise ServiceError("Invalid prompt.")
        response = await provider_post("https://api.anthropic.com/v1/messages", headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
            json={"model": model, "max_tokens": min(32000, max(1024, int(data.get("maxTokens") or 16000))), "messages": [{"role": "user", "content": data["prompt"]}]})
        if not response.is_success:
            return JSONResponse({"error": f"Claude request failed ({response.status_code}).", "retryAfter": response.headers.get("retry-after")}, status_code=response.status_code)
        result = response.json()
        if result.get("stop_reason") == "max_tokens":
            raise ServiceError("Claude output was truncated. Increase max tokens or shorten the story.")
        text = "\n".join(c["text"] for c in result.get("content", []) if c.get("type") == "text")
        if data.get("task") in ("story", "scenes", "visuals") or re.fullmatch(r"(?:refinement_[a-f0-9]{32}|visuals_[a-zA-Z0-9_-]{1,80})",str(data.get("task", ""))):
            service.write(project, lease, f"projects/{project}/assets/{data['task']}-response.txt", text.encode())
        return {"text": text}

    @app.post("/v1/tts")
    async def tts(request: Request):
        data = await payload(request)
        project = data.get("project")
        authorize(request, project, True)
        return await generate_tts(data, project, credentials(request)[1])

    async def generate_tts(data, project, lease):
        key = os.getenv("ELEVENLABS_API_KEY")
        if not key:
            raise ServiceError("Set ELEVENLABS_API_KEY and restart the companion.")
        if not isinstance(data.get("voiceId"), str) or not re.fullmatch(r"[a-zA-Z0-9]{1,80}", data["voiceId"]) or not isinstance(data.get("text"), str) or not 0 < js_length(data["text"]) <= 5000 or not valid_id(data.get("chunkId")):
            raise ServiceError("Invalid voice or text.")
        response = await provider_post("https://api.elevenlabs.io/v1/text-to-speech/"+data["voiceId"]+"/with-timestamps",
            headers={"xi-api-key": key}, json={"text": data["text"], "model_id": data.get("modelId") or "eleven_multilingual_v2", "voice_settings": data.get("settings") or {}})
        if not response.is_success:
            return JSONResponse({"error": f"ElevenLabs request failed ({response.status_code}).", "retryAfter": response.headers.get("retry-after")}, status_code=response.status_code)
        result = response.json()
        if result.get("audio_base64"):
            service.write(project, lease, f"projects/{project}/audio/{data['chunkId']}.mp3", base64.b64decode(result["audio_base64"]))
            if result.get("alignment"):
                service.write(project, lease, f"projects/{project}/subtitles/{data['chunkId']}-alignment.json", json.dumps(result["alignment"], ensure_ascii=False).encode())
        return result

    @app.post("/v1/render")
    async def render(request: Request):
        spec = await payload(request)
        project = spec.get("project")
        authorize(request, project, True)
        if any(job["project"] == project and job["status"] == "running" for job in service.jobs.values()):
            raise ServiceError("A render is already running for this project.", 409)
        job = service.create_job({"id": secrets.token_hex(8), "project": project, "status": "running", "progress": 0})
        service.job_tasks[job["id"]] = asyncio.create_task(service.render(project, spec, job))
        return JSONResponse(job.copy(), status_code=202)

    @app.get("/v1/jobs/{job_id}")
    async def job(request: Request, job_id: str):
        saved = service.jobs.get(job_id)
        if not saved:
            return JSONResponse({"error": "Unknown job."}, status_code=404)
        authorize(request, saved["project"])
        return saved

    @app.exception_handler(404)
    async def missing(request, error):
        return JSONResponse({"error": "Not found."}, status_code=404)
    return app
