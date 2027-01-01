import hashlib
import json
import os
import re
import secrets
from pathlib import Path

REPOSITORY = Path(__file__).resolve().parents[4]
PROTOCOL = "4"


class ServiceError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def valid_id(value):
    return isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}", value) is not None


def js_length(text):
    return len(text.encode("utf-16-le", errors="surrogatepass")) // 2


def atomic(file, data):
    file = Path(file)
    file.parent.mkdir(parents=True, exist_ok=True)
    temporary = file.with_name(file.name + "." + secrets.token_hex(8) + ".tmp")
    try:
        with temporary.open("xb") as handle:
            os.chmod(temporary, 0o600)
            handle.write(data.encode("utf-8") if isinstance(data, str) else data)
            handle.flush()
            os.fsync(handle.fileno())
        temporary.replace(file)
    finally:
        temporary.unlink(missing_ok=True)


def read_json(file, default=None):
    try:
        return json.loads(Path(file).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


class ProjectFiles:
    def __init__(self, root):
        self.root = Path(root).resolve()

    def contained(self, parts):
        file = self.root.joinpath(*parts).resolve()
        if not file.is_relative_to(self.root):
            raise ServiceError("Invalid relative path.")
        return file

    def safe_file(self, relative):
        if not isinstance(relative, str) or not relative or "\\" in relative:
            raise ServiceError("Invalid relative path.")
        parts = relative.split("/")
        if any(p in ("", ".", "..") or not re.fullmatch(r"[a-zA-Z0-9_. -]+", p) for p in parts):
            raise ServiceError("Invalid relative path.")
        if parts[0] not in ("prompts", "memory", "projects", "config"):
            raise ServiceError("Invalid directory.")
        if parts[0] == "projects":
            if len(parts) < 3 or not valid_id(parts[1]):
                raise ServiceError("Invalid project ID.")
        elif len(parts) != 2:
            raise ServiceError("Invalid file path.")
        current = self.root
        for part in parts:
            current = current / part
            if current.is_symlink():
                raise ServiceError("Symlink file paths are not supported.")
        return self.contained(parts)

    def inventory(self, prefix):
        if isinstance(prefix, str) and prefix.startswith("config"):
            raise ServiceError("Protected directory.")
        if isinstance(prefix, str) and re.fullmatch(r"projects/[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}", prefix):
            directory = self.contained(prefix.split("/"))
        else:
            directory = self.safe_file(prefix)
        output = []
        if not directory.exists():
            return output
        def walk(current, relative):
            for file in sorted(current.iterdir()):
                if file.is_symlink() or file.name.endswith(".tmp"):
                    continue
                name = relative + "/" + file.name
                if file.is_dir():
                    walk(file, name)
                elif file.is_file():
                    output.append({"path": name, "size": file.stat().st_size})
        walk(directory, prefix)
        return output

    def initialize(self):
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        for name in ("prompts", "memory", "projects", "config"):
            (self.root / name).mkdir(exist_ok=True)
        def exclusive(file, content):
            try:
                with file.open("xb") as handle:
                    os.chmod(file, 0o600)
                    handle.write(content)
            except FileExistsError:
                pass
            return file.read_text(encoding="utf-8").strip()
        token = exclusive(self.root / "config/companion-token", secrets.token_hex(32).encode())
        device = exclusive(self.root / "config/device-id", secrets.token_hex(8).encode())
        for name in ("story-generation.md", "scene-generation.md"):
            exclusive(self.root / "prompts" / name, (REPOSITORY / "companion/defaults" / name).read_bytes())
        for name, value in {"preferences.json": {}, "character-profiles.json": {}, "generation-history.json": []}.items():
            exclusive(self.root / "memory" / name, json.dumps(value).encode())
        return token, device

    def write(self, relative, data):
        atomic(self.safe_file(relative), data)
        return {"size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
