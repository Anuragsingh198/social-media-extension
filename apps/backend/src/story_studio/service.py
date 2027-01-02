import asyncio
import json

from .access import Access
from .media import Media
from .storage import ProjectFiles, ServiceError, atomic, read_json, valid_id
from .repository import SqliteRepository
from .runtime_lock import RuntimeLock
from .workflows import Workflows
from .cloud.client import CloudSync
from .project_context import ProjectContext


class PersistedJob(dict):
    def __init__(self, values, save):
        super().__init__(values)
        self.save = save

    def __setitem__(self, key, value):
        super().__setitem__(key, value)
        self.save(self)

    def update(self, *args, **kwargs):
        super().update(*args, **kwargs)
        self.save(self)


class CompanionService:
    def __init__(self, root):
        self.files = ProjectFiles(root)
        self.access, self.media = Access(self.files), Media(self.files)
        self.jobs, self.job_tasks = {}, {}
        self.sync_errors = {}
        self.repository = SqliteRepository(self.files)
        self.context = ProjectContext(self)
        self.cloud = CloudSync(self)
        self.workflows = Workflows(self)
        from .profiles import Profiles
        self.profiles=Profiles(self)
        self.runtime_lock = RuntimeLock(self.files.contained(["config", "python-runtime.lock"]))

    def initialize(self):
        self.token, self.device = self.files.initialize()
        self.runtime_lock.acquire()
        try:
            self.repository.open()
            self.repository.recover_exports()
            self.repository.import_all()
            self.cloud.initialize()
            for job in self.repository.load_jobs():
                if job["status"] == "running":
                    receipt = read_json(self.files.safe_file(f"projects/{job['project']}/assets/render-receipt.json"), {})
                    if receipt.get("job") == job["id"] and self.files.safe_file(f"projects/{job['project']}/output/final.mp4").is_file():
                        job.update(status="complete", progress=100, result=receipt["result"])
                    else:
                        job.update(status="failed", error="Render was interrupted by a backend restart. Review saved output before resetting render.")
                    self.repository.save_job(job)
                self.jobs[job["id"]] = PersistedJob(job, self.repository.save_job)
            self.workflows.recover()
        except BaseException:
            self.repository.close()
            self.runtime_lock.close()
            raise

    def authorize(self, project, session, lease="", write=False):
        if not valid_id(project):
            raise ServiceError("Invalid project.")
        key = self.access.authorize(project, session)
        if write:
            self.access.check_write(project, lease)
        return key

    def write(self, project, lease, relative, data):
        # This synchronous atomic write has no await between lease validation and commit.
        self.access.check_write(project, lease)
        if relative in (f'projects/{project}/assets/prompt-registry.json', f'projects/{project}/assets/scene-refinements.json',f'projects/{project}/assets/profile-routing.json',f'projects/{project}/assets/profile-history.json'):
            raise ServiceError('Use prompt history controls to preserve immutable versions.', 409)
        if relative == f"projects/{project}/project-state.json":
            self.cloud.writable(project)
            from .video_length import validate_creation_length
            row = self.repository.row(project)
            previous = json.loads(bytes(row['checkpoint'])) if row and row['checkpoint'] else None
            validate_creation_length(previous, json.loads(data))
            self.context.before_checkpoint(project, data)
            return self.repository.save_checkpoint(project, data)
        is_prompt = bool(project and relative.startswith('projects/'+project+'/prompts/') and relative.endswith('.md'))
        if is_prompt:
            self.context.valid_name(relative.rsplit('/',1)[-1])
            if len(data) > 128*1024:
                raise ServiceError('Prompt content exceeds 128 KiB.')
            self.context.import_prompts(project)
            path = self.files.safe_file(relative)
            active = self.access.active(project)
            if active and active['owner'] != 'Cloud write' and path.exists() and path.read_bytes() != data:
                raise ServiceError('Stop the project before changing a generation prompt.', 409)
        result = self.files.write(relative, data)
        self.repository.register_file(project, relative, data)
        if is_prompt:
            self.context.import_prompts(project)
        return result

    def create_job(self, values):
        job = PersistedJob(values, self.repository.save_job)
        self.repository.save_job(job)
        self.jobs[job["id"]] = job
        return job

    async def acquire_lease(self, project, key, allow_offline=False):
        if self.cloud.transport.configured and key and not self.cloud.linked(project):
            # Convert an authenticated project only after its media snapshot verifies.
            await self.cloud.link(project, key)
        if self.cloud.linked(project):
            await self.cloud.load_context(project, key)
        self.reserve(project)
        cloud_owned = False
        try:
            try:
                state = json.loads(self.repository.checkpoint(project))
            except FileNotFoundError:
                state = {}  # Existing file/access API clients may reserve a project before its first checkpoint.
            if state.get('cloudManaged') and not self.cloud.linked(project):
                raise ServiceError('Restore or reconnect this cloud-managed project before running it.', 409)
            if self.cloud.linked(project):
                await self.cloud.acquire(project)
                cloud_owned = True
                # Publish pending recovery and local edits before dispatching browser work.
                await self.cloud.sync(project, key, owned=True)
            self.access.reservations.discard(project)
            return {"lease": self.access.acquire(project, "Story Studio "+self.device), "offline": False}
        except Exception:
            if cloud_owned:
                try:
                    await self.cloud.release(project)
                except Exception:
                    pass
            raise
        finally:
            self.access.reservations.discard(project)

    def reserve(self, project):
        if self.access.active(project) or project in self.access.reservations:
            raise ServiceError("Project is busy.", 409)
        self.access.reservations.add(project)

    def isolate_memory(self, project):
        for name, history in [("character-profiles.json", False), ("generation-history.json", True)]:
            file = self.files.root / "memory" / name
            data = read_json(file)
            entries = [v for v in data if v.get("id") == project] if history else [data[project]] if project in data else []
            if not entries:
                continue
            asset = "legacy-history.json" if history else "legacy-character-profile.json"
            atomic(self.files.safe_file(f"projects/{project}/assets/{asset}"), json.dumps(entries, ensure_ascii=False))
            if history:
                data = [v for v in data if v.get("id") != project]
            else:
                del data[project]
            atomic(file, json.dumps(data, ensure_ascii=False))

    async def wait_renders(self, project):
        tasks = [task for job_id, task in self.job_tasks.items() if self.jobs[job_id]["project"] == project]
        if tasks:
            await asyncio.gather(*tasks)

    async def finish_sync(self, project, key):
        if self.cloud.linked(project):
            try:
                await self.cloud.sync(project, key, owned=True)
            finally:
                await self.cloud.release(project)

    async def render(self, project, spec, job):
        try:
            result = await self.media.render(project, spec, job)
            if isinstance(result.get('duration'), (int, float)):
                try:
                    state = json.loads(self.repository.checkpoint(project))
                except FileNotFoundError:
                    state = {}  # Retain the standalone rendering API contract.
                timing = {'version': 1, 'target': state.get('videoLength'), 'narrationSeconds': result['duration'],
                    'finalSeconds': result.get('finalDuration', result['duration']), 'fps': 30, 'authority': 'measured-audio'}
                atomic(self.files.safe_file(f'projects/{project}/assets/final-timing.json'), json.dumps(timing))
            atomic(self.files.safe_file(f"projects/{project}/assets/render-receipt.json"), json.dumps({"job": job["id"], "result": result}))
            job.update(status="complete", result=result)
        except Exception as error:
            job.update(status="failed", error=str(error))
        finally:
            self.job_tasks.pop(job["id"], None)

    async def close(self):
        await self.workflows.close()
        await self.cloud.close()
        if self.job_tasks:
            await asyncio.gather(*list(self.job_tasks.values()), return_exceptions=True)
        self.repository.close()
        self.runtime_lock.close()
