"""Durable stage scheduler. Browser commands are claimed once, never replayed on a timer."""
import asyncio
import hashlib
import json
import secrets
import time

from .repository import compact, stamp
from .storage import ServiceError, valid_id

ACTIVE = {"running", "pausing", "stopping", "handing-off"}


class Workflows:
    def __init__(self, service):
        self.service = service
        self.repo = service.repository
        self.contexts = {}  # Session keys and fencing leases stay in process memory only.
        self.task = None
        self.provider_tasks = {}
        self.finalizers = set()
        self.lock = asyncio.Lock()

    def get(self, project):
        row = self.repo.connection.execute("SELECT details FROM workflow_runs WHERE project_id=?", (project,)).fetchone()
        return json.loads(row[0]) if row else None

    def command(self, command_id):
        row = self.repo.connection.execute("SELECT details FROM workflow_commands WHERE id=?", (command_id,)).fetchone()
        return json.loads(row[0]) if row else None

    def save(self, run, command=None):
        with self.repo.transaction():
            self.repo.connection.execute("INSERT INTO workflow_runs VALUES (?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET id=excluded.id,status=excluded.status,executor=excluded.executor,details=excluded.details,updated_at=excluded.updated_at",
                (run["project"], run["id"], run["status"], run["executor"], compact(run), stamp()))
            if command:
                self.repo.connection.execute("INSERT INTO workflow_commands VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,details=excluded.details,updated_at=excluded.updated_at",
                    (command["id"], run["project"], run["id"], command["status"], compact(command), stamp()))

    def public(self, project):
        run = self.get(project)
        if not run:
            return {"status": "idle", "active": False}
        command = self.command(run.get("command"))
        syncing = bool(self.contexts.get(project, {}).get("syncing"))
        return {"id": run["id"], "status": "cloud-sync" if syncing else "waiting-for-profile" if run.get("waiting") else run["status"], "active": run["status"] in ACTIVE or syncing,
            "stage": run["queue"][run["cursor"]] if run["cursor"] < len(run["queue"]) else {"kind": "render"},
            "executor": run["executor"], "error": run.get("error"),
            "commandStatus": command.get("status") if command else None,"phase":command.get("phase") if command else None,
            "message": run.get("waiting") or (command.get("message") if command else None), "waitingForProfile":bool(run.get("waiting")),
            "render": self.service.jobs.get(run.get("renderJob"), {})}

    def state(self, project):
        return json.loads(self.repo.checkpoint(project))

    def checkpoint(self, project, status, message):
        state = self.state(project)
        state["status"], state["updated"] = status, stamp()
        state.setdefault("logs", []).append(stamp()+" "+message)
        self.repo.save_checkpoint(project, json.dumps(state, ensure_ascii=False, indent=2).encode())
        self.service.files.write(f"projects/{project}/logs/workflow.log", ("\n".join(state["logs"])+"\n").encode())
        return state

    def recover(self):
        # Process restart loses browser authority. Preserve every checkpoint and require an explicit resume.
        rows = self.repo.connection.execute("SELECT project_id FROM workflow_runs").fetchall()
        for row in rows:
            run = self.get(row[0])
            if run["status"] not in ACTIVE:
                continue
            command = self.command(run.get("command"))
            if command and command["status"] == "claimed":
                command["status"] = "uncertain"
            run.update(status="paused", error="Backend restarted. Resume to recover saved work; unconfirmed submissions require review.")
            self.save(run, command)
            self.checkpoint(run["project"], "paused", run["error"])

    async def start(self, project, executor, session, key, offline=False):
        if not valid_id(executor):
            raise ServiceError("Invalid browser executor ID.")
        async with self.lock:
            previous = self.get(project)
            if previous and previous["status"] in ACTIVE:
                if previous["executor"] != executor:
                    raise ServiceError("The backend is running this project in another profile. Stop or hand off that run first.", 409)
                return self.public(project)
            lease = await self.service.acquire_lease(project, key, offline)
            try:
                state = self.state(project)
                # Rebuild the schedule from the current plan on every explicit resume. Domain guards
                # reuse completed assets and reconcile interrupted downloads without paid resubmission.
                run = {"id": secrets.token_hex(16), "project": project, "executor": executor,
                    "status": "running", "queue": [{"kind": "story"}, {"kind": "scenes"}], "cursor": 0}
                self.contexts[project] = {"lease": lease["lease"], "session": session, "key": key}
                self.save(run)
                self.checkpoint(project, "running", "Resuming workflow. Backend owns execution; the panel may be closed.")
                return self.public(project)
            except BaseException:
                self.service.access.release(project, lease["lease"])
                self.contexts.pop(project, None)
                raise

    def owned(self, run):
        context = self.contexts.get(run["project"])
        if not context:
            raise ServiceError("Workflow owner was interrupted. Resume the project.", 409)
        active = self.service.access.active(run["project"])
        if not active or active["token"] != context["lease"]:
            raise ServiceError("Workflow ownership changed. This executor is fenced off.", 409)
        return context

    async def control(self, project, action, force=False):
        async with self.lock:
            run = self.get(project)
            if not run or run["status"] not in ACTIVE:
                return self.public(project)
            run["status"] = {"pause": "pausing", "stop": "stopping", "handoff": "handing-off"}[action]
            command = self.command(run.get("command"))
            self.save(run)
            if force or not command or command["status"] != "claimed":
                if command and command["status"] == "claimed":
                    command["status"] = "uncertain"
                    self.save(run, command)
                await self.finish(run, "paused" if action != "stop" else "stopped", "Checkpoint saved. Resume from any paired, unlocked profile.")
            return self.public(project)

    def check_executor(self, run, executor, command_id=None):
        if not run or run["status"] not in ACTIVE or run["executor"] != executor:
            raise ServiceError("This browser no longer owns the workflow.", 409)
        if command_id and run.get("command") != command_id:
            raise ServiceError("Stale workflow command.", 409)
        return self.owned(run)

    async def reassign(self,project,identity):
        async with self.lock:
            run=self.get(project)
            if not run or run['status']!='running':raise ServiceError('Start or resume the project before choosing an unsubmitted stage.',409)
            context=self.owned(run);command=self.command(run.get('command'))
            if command and command['status']!='ready':raise ServiceError('Submitted work stays with its original profile until recovered. Stop and reconcile it first.',409)
            stage=run['queue'][run['cursor']]
            routing=self.service.profiles.routing(project)
            if not routing.get('enabled'):raise ServiceError('Enable coordinated profiles first.',409)
            required=self.service.profiles.requirements(stage,self.state(project))
            old=dict(routing.get('preferred',{}));routing['preferred']={**old,**{p:identity for p in required}}
            self.service.profiles.write(project,'assets/profile-routing.json',routing)
            candidate,reason=self.service.profiles.candidate(project,stage,self.state(project),identity)
            if candidate!=identity:
                routing['preferred']=old;self.service.profiles.write(project,'assets/profile-routing.json',routing)
                raise ServiceError(reason or 'This profile cannot safely execute the current stage.',409)
            run['executor']=identity;context['session']=self.service.profiles.session(identity,project);run.pop('waiting',None);self.save(run)
            self.service.profiles.event(project,action='manually-assigned',profile=identity,stage=stage)
            return self.public(project)

    async def claim(self, project, executor, session):
        async with self.lock:
            run = self.get(project)
            context = self.check_executor(run, executor)
            if context["session"] != session:
                # A newly unlocked panel in the same profile can observe/control, but cannot
                # silently replace a running executor's session or lease.
                raise ServiceError("The workflow belongs to another browser session. Hand it off before resuming.", 409)
            await self.service.cloud.guard(project)
            command = self.command(run.get("command"))
            if not command or command["status"] != "ready" or run["status"] != "running":
                return {"command": None, "status": run["status"]}
            command.update(status="claimed", heartbeat=time.time())
            coordinated=self.service.profiles.routing(project).get('enabled',False)
            if coordinated:
                candidate,reason=self.service.profiles.candidate(project,command['stage'],self.state(project),executor)
                if candidate!=executor:raise ServiceError(reason or 'This stage is assigned to another profile.',409)
                self.service.profiles.event(project,action='claimed',profile=executor,stage=command['stage'],command=command['id'])
            self.save(run, command)  # Commit before delivering: a lost HTTP response is uncertain.
            return {"command": {"id": command["id"], "stage": command["stage"]}, "lease": context["lease"], "status": run["status"],"coordinated":coordinated}

    def heartbeat(self, project, executor, command_id, message=None,phase=None):
        run = self.get(project)
        self.check_executor(run, executor, command_id)
        command = self.command(command_id)
        if not command or command["status"] != "claimed":
            raise ServiceError("This command is no longer active.", 409)
        command["heartbeat"] = time.time()
        if phase in ("generating","downloading","uploading"):command["phase"]=phase
        if isinstance(message, str):
            command["message"] = message[:2000]
        self.save(run, command)
        return {"status": run["status"]}

    def record_provider_failure(self,project,executor,command,error,error_code):
        from .profiles import HOLDS
        code=error_code if isinstance(error_code,str) else None
        text=str(error or '').lower()
        if not code and any(v in text for v in ('insufficient credits','not enough credits','out of credits')):code='FLOW_CREDITS'
        if not code and any(v in text for v in ('rate limit','usage limit','too many requests','(429)')):code='RATE_LIMIT'
        if not code and any(v in text for v in ('unusual activity','account restricted','account suspended')):code='ACCOUNT_RESTRICTED'
        if not code and any(v in text for v in ('sign in','session expired','authentication expired')):code='AUTH_REQUIRED'
        platform=({'audio':'elevenlabs','visuals':'flow'}.get(command['stage']['kind']) or self.state(project).get('settings',{}).get('writerPlatform','claude'))
        if code in HOLDS:self.service.profiles.hold(project,executor,code,str(error),platform)
        if self.service.profiles.row(executor):self.service.profiles.event(project,action='failed',profile=executor,stage=command['stage'],error=str(error),errorCode=code)

    async def complete(self, project, executor, command_id, ok, result, error, error_code=None):
        async with self.lock:
            run = self.get(project)
            command = self.command(command_id)
            # Lost completion responses may be retried; an acknowledged receipt is immutable.
            if command and command["run"] == (run or {}).get("id") and command["status"] == "complete" and run["executor"] == executor:
                return self.public(project)
            self.check_executor(run, executor, command_id)
            if not command or command["status"] != "claimed":
                raise ServiceError("Command was not claimed.", 409)
            if not ok:self.record_provider_failure(project,executor,command,error,error_code)
            if run["status"] != "running":
                command["status"] = "complete" if ok else "uncertain"
                self.save(run, command)
                await self.finish(run, "stopped" if run["status"] == "stopping" else "paused", "Checkpoint saved. Resume from any paired, unlocked profile.")
            elif not ok:
                command["status"] = "uncertain"
                self.save(run, command)
                await self.finish(run, "needs-attention", str(error or "Browser operation interrupted.")[:4000])
            else:
                if command["stage"]["kind"] == "scenes":
                    chunks = result.get("chunks") if isinstance(result, dict) else None
                    if not isinstance(chunks, list) or not chunks or len(chunks) > 10000 or len(set(chunks)) != len(chunks) or not all(valid_id(c) for c in chunks):
                        raise ServiceError("Invalid narration schedule.")
                    plans=[{"kind":"visual-plan","item":c} for c in chunks] if self.service.profiles.routing(project).get("enabled") else []
                    run["queue"] = run["queue"][:2]+[{"kind": "audio", "item": c} for c in chunks]+[{"kind": "timeline"}]+plans+[{"kind": "visuals", "item": c} for c in chunks]+[{"kind": "assembly"}]
                if self.service.profiles.row(executor):self.service.profiles.event(project,action='completed',profile=executor,stage=command['stage'],command=command_id)
                command["status"] = "complete"
                run["cursor"] += 1
                run.pop("command", None)
                self.save(run, command)
            return self.public(project)

    async def finish(self, run, status, message):
        project = run["project"]
        context = self.owned(run)
        command = self.command(run.get('command'))
        if command and command['status'] == 'claimed':
            command['status'] = 'uncertain'
            self.save(run, command)
        pending = [task for task, owner in self.provider_tasks.items() if owner == project and not task.done()]
        if pending:
            # An accepted paid request cannot safely be cancelled/reissued. Let the backend
            # save its output under the current fence before releasing this project.
            context["finalizing"] = True
            run["status"] = "stopping" if status == "stopped" else "pausing"
            self.save(run)
            async def later():
                await asyncio.gather(*pending, return_exceptions=True)
                async with self.lock:
                    if self.contexts.get(project) is context:
                        context.pop("finalizing", None)
                        await self.finish(run, status, message)
            task = asyncio.create_task(later())
            self.finalizers.add(task)
            task.add_done_callback(self.finalizers.discard)
            return
        # Invalidate old browser writes before allowing another profile to claim work.
        self.checkpoint(project, status, message)
        run.update(status=status, error=message if status == "needs-attention" else None)
        self.save(run)
        self.service.access.reservations.add(project)
        async def finalize():
            try:
                await self.service.wait_renders(project)
                await self.service.finish_sync(project, context["key"])
            except Exception as error:
                self.service.sync_errors[project] = str(error)
                run["error"] = "Checkpoint saved. Project sync needs attention: "+str(error)
                self.save(run)
            finally:
                self.service.access.release(project, context["lease"])
                self.service.access.reservations.discard(project)
                self.contexts.pop(project, None)
        if self.service.cloud.linked(project):
            context['syncing'] = True
            task = asyncio.create_task(finalize())
            self.finalizers.add(task)
            task.add_done_callback(self.finalizers.discard)
        else:
            await finalize()

    async def tick(self):
        async with self.lock:
            for project in list(self.contexts):
                run = self.get(project)
                try:
                    context = self.owned(run)
                    if context.get("finalizing") or context.get("syncing"):
                        continue
                    await self.service.cloud.guard(project)
                    self.service.access.renew(project, context["lease"])
                    session = self.service.access.sessions.get(context["session"])
                    if session:
                        session["expires"] = time.time()*1000+12*3600000
                    active = self.service.access.active(project)
                    if active.get("stopRequested"):
                        run["status"] = "stopping"
                    elif active.get("pauseRequested"):
                        run["status"] = "pausing"
                    self.save(run)
                    command = self.command(run.get("command"))
                    if command and command["status"] == "claimed":
                        if time.time()-command["heartbeat"] > 90:
                            command["status"] = "uncertain"
                            self.save(run, command)
                            await self.finish(run, "paused", "Browser executor disconnected. Saved assets are safe. Resume to reconcile the interrupted item.")
                        continue
                    if run["status"] != "running":
                        await self.finish(run, "stopped" if run["status"] == "stopping" else "paused", "Checkpoint saved. Resume from any paired, unlocked profile.")
                        continue
                    if run["cursor"] < len(run["queue"]):
                        if not command:
                            command = {"id": secrets.token_hex(16), "run": run["id"], "stage": run["queue"][run["cursor"]], "status": "ready"}
                            if self.service.profiles.routing(project).get('enabled'):
                                target,reason=self.service.profiles.candidate(project,command['stage'],self.state(project),run['executor'])
                                if not target:
                                    run['waiting']=reason;self.save(run);continue
                                run.pop('waiting',None)
                                run['executor']=target;context['session']=self.service.profiles.session(target,project)
                                self.service.profiles.event(project,action='assigned',profile=target,stage=command['stage'],command=command['id'])
                            run["command"] = command["id"]
                            self.save(run, command)
                        if command and command['status']=='ready' and self.service.profiles.routing(project).get('enabled'):
                            target,reason=self.service.profiles.candidate(project,command['stage'],self.state(project),run['executor'])
                            if not target:run['waiting']=reason;self.save(run);continue
                            if target!=run['executor']:
                                run['executor']=target;context['session']=self.service.profiles.session(target,project)
                                self.service.profiles.event(project,action='reassigned-before-claim',profile=target,stage=command['stage'])
                            run.pop('waiting',None);self.save(run)
                        continue
                    await self.render(run)
                except Exception as error:
                    try:
                        await self.finish(run, "needs-attention", str(error))
                    except Exception:
                        # Ownership loss must never overwrite another owner's checkpoint.
                        run.update(status="needs-attention", error=str(error))
                        self.save(run)
                        self.contexts.pop(project, None)

    async def render(self, run):
        project = run["project"]
        state = self.state(project)
        saved = state.get("render") or {}
        final = self.service.files.safe_file(f"projects/{project}/output/final.mp4")
        if saved.get("status") == "complete" and final.is_file():
            await self.finish(run, "complete", "Production complete.")
            return
        if saved.get("job"):
            job = self.service.jobs.get(saved["job"])
            if not job or job["status"] == "failed":
                raise ServiceError((job or {}).get("error", "Previous render needs review before retrying."))
            run["renderJob"] = job["id"]
            self.save(run)
            if job["status"] == "complete":
                if not final.is_file():
                    raise ServiceError("Final video verification failed.")
                state["render"]["status"] = "complete"
                self.repo.save_checkpoint(project, json.dumps(state, ensure_ascii=False, indent=2).encode())
                await self.finish(run, "complete", "Production complete.")
            return
        if saved.get("status") == "inflight":
            raise ServiceError("Previous render may have started. Review it before resetting render.")
        assembly = json.loads(self.service.files.safe_file(f"projects/{project}/assets/assembly.json").read_bytes())
        settings = state["settings"]
        spec = {"project": project, **assembly, "ratio": settings["ratio"], "music": state.get("music"),
            "musicVolume": settings.get("musicVolume", 0), "effects": [{"file": state["sfx"], "at": 0, "volume": 0.1}] if state.get("sfx") else []}
        if settings.get("burnSubtitles"):
            spec["subtitles"] = "subtitles/narration.srt"
        job = self.service.create_job({"id": secrets.token_hex(8), "project": project, "status": "running", "progress": 0})
        state["render"] = {"status": "inflight", "job": job["id"]}
        self.repo.save_checkpoint(project, json.dumps(state, ensure_ascii=False, indent=2).encode())
        run["renderJob"] = job["id"]
        self.save(run)
        self.service.job_tasks[job["id"]] = asyncio.create_task(self.service.render(project, spec, job))

    def provider_command(self, project, parent):
        run = self.get(project)
        context = self.owned(run) if run and run["status"] in ACTIVE else None
        command = self.command(parent)
        if not context or run.get("command") != parent or not command or command["status"] != "claimed":
            raise ServiceError("Provider command is no longer owned by this run.", 409)
        return run, context

    def save_provider(self, project, run_id, job):
        with self.repo.transaction():
            self.repo.connection.execute("INSERT INTO workflow_commands VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,details=excluded.details,updated_at=excluded.updated_at",
                (job["id"], project, run_id, job["status"], compact(job), stamp()))

    def start_provider(self, project, parent, operation, lease, data, generator):
        run, context = self.provider_command(project, parent)
        if context["lease"] != lease or not valid_id(operation):
            raise ServiceError("Invalid provider operation owner.", 409)
        identity = parent+"-"+operation
        fingerprint = hashlib.sha256(compact(data).encode()).hexdigest()
        previous = self.command(identity)
        if previous:
            if previous.get("fingerprint") != fingerprint:
                raise ServiceError("Provider operation ID was reused with different input.", 409)
            return {"operation": operation}
        job = {"id": identity, "parent": parent, "run": run["id"], "fingerprint": fingerprint, "status": "provider-running"}
        self.save_provider(project, run["id"], job)

        async def perform():
            try:
                response = await generator(data, project, lease)
                if hasattr(response, "status_code"):
                    job.update(status="provider-failed", code=response.status_code, result=json.loads(response.body))
                else:
                    # TTS bytes have already been verified and saved by the backend. Keep
                    # only the receipt and alignment in SQLite, rather than duplicating audio.
                    result = {**response}
                    if result.pop("audio_base64", None):
                        result["audio_saved"] = True
                    job.update(status="provider-complete", result=result)
            except Exception as error:
                job.update(status="provider-failed", code=getattr(error, "status", 502), result={"error": str(error)})
            self.save_provider(project, run["id"], job)
        task = asyncio.create_task(perform())
        self.provider_tasks[task] = project
        task.add_done_callback(lambda done: self.provider_tasks.pop(done, None))
        return {"operation": operation}

    def provider_status(self, project, parent, operation):
        run, _ = self.provider_command(project, parent)
        if not valid_id(operation):
            raise ServiceError("Invalid provider operation.")
        job = self.command(parent+"-"+operation)
        if not job or job.get("run") != run["id"]:
            raise ServiceError("Unknown provider operation.", 404)
        return {"status": job["status"], "code": job.get("code"), "result": job.get("result")}

    async def loop(self):
        while True:
            await self.tick()
            await asyncio.sleep(2)

    async def close(self):
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        if self.provider_tasks:
            await asyncio.gather(*list(self.provider_tasks), return_exceptions=True)
        if self.finalizers:
            await asyncio.gather(*list(self.finalizers), return_exceptions=True)
        # Keep durable running records for restart recovery, without cancelling or replaying browser work.
