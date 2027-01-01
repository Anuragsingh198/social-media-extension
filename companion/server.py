"""Start the Python companion from the repository, preserving FLOW_STUDIO_HOME."""
import os
import socket
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "apps/backend/src"))

if __name__ == "__main__":
    import uvicorn
    from dotenv import load_dotenv
    load_dotenv(os.getenv("FLOW_STUDIO_ENV_FILE") or Path(__file__).resolve().parents[1] / ".env", override=False)
    from story_studio.api import create_app
    port = int(os.getenv("FLOW_STUDIO_PORT", "8765"))
    # Bind before initialization, so an existing companion remains untouched.
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        listener.bind(("127.0.0.1", port))
    except OSError:
        listener.close()
        sys.exit(f"Port {port} is already in use. Stop the existing companion after its workflow is paused, then start Python again.")
    app = create_app(announce=True)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, access_log=False, log_level="warning"))
    print(f"Story Studio Python companion on 127.0.0.1:{port}", flush=True)
    server.run(sockets=[listener])
