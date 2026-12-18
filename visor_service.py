"""
Client for Neuevisor's index service, which serves semantic search and the
visor MCP endpoint on one loopback port. Hyperagent starts it when nothing
answers, the same way Neuevisor does, and never stops it: the service is shared.
"""

import json
import os
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

from helpers import HYPERSPACE_ROOT, logger

NEUEVISOR_DIR = HYPERSPACE_ROOT / ".neuevisor"
_DATA_DIR = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "Neuevisor"
NEUEVISOR_PYTHON = _DATA_DIR / "venv" / "Scripts" / "python.exe"
VISOR_LOCK_FILE = _DATA_DIR / "state" / "visor-service.json"
HOST = "127.0.0.1"
DEFAULT_PORT = 8738
READY_WAIT_SECONDS = 30
# Detached, new process group, no console window: the service outlives Hyperagent.
_DETACHED = 0x00000008 | 0x00000200 | 0x08000000
# Loopback only, so system proxy settings never apply.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def port() -> int:
    """The running service's port from its lock file, else the default."""
    try:
        return int(json.loads(VISOR_LOCK_FILE.read_text(encoding="utf-8"))["port"])
    except (OSError, ValueError, KeyError, TypeError):
        return DEFAULT_PORT


def _request(method: str, path: str, payload: dict | None = None, timeout: float = 30.0) -> dict:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(f"http://{HOST}:{port()}{path}", data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    with _OPENER.open(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def healthy(timeout: float = 1.0) -> bool:
    try:
        return "state" in _request("GET", "/health", timeout=timeout)
    except (OSError, ValueError):
        return False


def search(query: str, top_k: int = 5) -> list[dict]:
    """Semantic search hits; keyword and exact-ID hits while the models load."""
    try:
        return _request("POST", "/search", {"query": query, "top_k": top_k}).get("hits", [])
    except urllib.error.HTTPError as e:
        logger.warning("visor search refused (%d): %s", e.code, e.read().decode("utf-8", "replace"))
    except (OSError, ValueError) as e:
        logger.error("visor search failed: %s", e)
    return []


def ensure_running() -> bool:
    """Start the index service when nothing answers, then wait for it; True once it answers."""
    if healthy():
        logger.info("visor service already running on port %d", port())
        return True
    if not NEUEVISOR_PYTHON.exists():
        logger.warning("Neuevisor venv missing at %s - visor tools unavailable", NEUEVISOR_PYTHON)
        return False
    proc = subprocess.Popen([str(NEUEVISOR_PYTHON), "-m", "core.service"], cwd=str(NEUEVISOR_DIR),
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, creationflags=_DETACHED)
    logger.info("launched visor service (PID %d)", proc.pid)
    deadline = time.monotonic() + READY_WAIT_SECONDS
    while time.monotonic() < deadline:
        time.sleep(0.5)
        if proc.poll() is not None:
            # Another instance may have won the port race; it is fine if one answers.
            if healthy():
                return True
            logger.error("visor service exited during startup (code %d)", proc.returncode)
            return False
        if healthy():
            logger.info("visor service ready on port %d", port())
            return True
    logger.warning("visor service did not answer within %ds", READY_WAIT_SECONDS)
    return False
