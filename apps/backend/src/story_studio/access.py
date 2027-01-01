import asyncio
import base64
import hashlib
import hmac
import json
import secrets
import time

from .storage import ServiceError, js_length, read_json, valid_id


def now():
    return time.time() * 1000


def derive(password, salt):
    if not isinstance(password, str) or not 12 <= js_length(password) <= 1024:
        raise ServiceError("Use a project password of 12–1024 characters.")
    key = hashlib.scrypt(password.encode("utf-8"), salt=base64.b64decode(salt), n=32768, r=8, p=1, dklen=32, maxmem=64*1024*1024)
    verifier = base64.b64encode(hmac.new(key, b"flow-studio-project-verifier-v1", hashlib.sha256).digest()).decode()
    return key, verifier


class Access:
    lease_ms = 30 * 60 * 1000

    def __init__(self, files):
        self.files = files
        self.sessions, self.leases, self.failures = {}, {}, {}
        self.reservations = set()
        self.password_lock = asyncio.Lock()

    def record_path(self, project):
        if not valid_id(project):
            raise ServiceError("Invalid project ID.")
        return self.files.contained(["config", "project-access", project + ".json"])

    def record(self, project):
        return read_json(self.record_path(project))

    def issue(self, project, key):
        token = secrets.token_urlsafe(32)
        self.sessions[token] = {"id": project, "key": key, "expires": now() + 12*3600000}
        return {"session": token}

    async def create(self, project, password, existing=False):
        async with self.password_lock:
            if self.record(project):
                raise ServiceError("Project already has a password.", 409)
            exists = self.files.contained(["projects", project]).is_dir()
            if exists != existing:
                raise ServiceError("Project not found." if existing else "Project already exists.", 409)
            salt = base64.b64encode(secrets.token_bytes(16)).decode()
            key, verifier = await asyncio.to_thread(derive, password, salt)
            file = self.record_path(project)
            file.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            try:
                with file.open("x", encoding="utf-8") as handle:
                    import os
                    os.chmod(file, 0o600)
                    json.dump({"version": 1, "salt": salt, "verifier": verifier}, handle)
            except FileExistsError:
                raise ServiceError("Project already has a password.", 409)
            return self.issue(project, key)

    async def unlock(self, project, password):
        async with self.password_lock:
            record = self.record(project)
            if not record:
                raise ServiceError("This legacy project has no password.", 404)
            failure = self.failures.get(project, {})
            if failure.get("count", 0) >= 5 and now() - failure["at"] < 60000:
                raise ServiceError("Too many attempts. Try again in a minute.", 429)
            key, verifier = await asyncio.to_thread(derive, password, record["salt"])
            if not hmac.compare_digest(verifier, record["verifier"]):
                count = failure.get("count", 0) if now() - failure.get("at", 0) < 60000 else 0
                self.failures[project] = {"count": count+1, "at": now()}
                raise ServiceError("Incorrect project password.", 403)
            self.failures.pop(project, None)
            return self.issue(project, key)

    def authorize(self, project, token):
        if not self.record(project):
            return None
        session = self.sessions.get(token)
        if not session or session["id"] != project or session["expires"] < now():
            raise ServiceError("Unlock this project with its password.", 403)
        return session["key"]

    def active(self, project):
        lease = self.leases.get(project)
        return lease if lease and lease["expires"] > now() else None

    def acquire(self, project, owner):
        if self.active(project) or project in self.reservations:
            raise ServiceError("This project is already running in another session.", 409)
        token = secrets.token_urlsafe(32)
        self.leases[project] = {"token": token, "owner": owner[:80], "expires": now()+self.lease_ms}
        return token

    def check_write(self, project, token):
        lease = self.active(project)
        if project in self.reservations:
            raise ServiceError("Project is syncing or being reserved. Try again after it finishes.", 409)
        if lease and lease["token"] != token:
            raise ServiceError("Project is running in another session.", 409)
        if not lease and token:
            raise ServiceError("Project lease expired. Pause and resume to acquire a new lease.", 409)
        if lease:
            lease["expires"] = now()+self.lease_ms

    def renew(self, project, token):
        lease = self.active(project)
        if not lease or lease["token"] != token:
            raise ServiceError("Project lease expired.", 409)
        lease["expires"] = now()+self.lease_ms

    def release(self, project, token):
        if self.leases.get(project, {}).get("token") == token:
            self.leases.pop(project, None)

    def begin_release(self, project, token):
        if not token or self.leases.get(project, {}).get("token") != token:
            raise ServiceError("Project lease belongs to another session or was replaced.", 409)

    def lock(self, project, token):
        if self.sessions.get(token, {}).get("id") == project:
            self.sessions.pop(token, None)
