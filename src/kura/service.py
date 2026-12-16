"""Keep kura running in the background on macOS with launchd: started at login, restarted if it stops.

The plist is written fresh on every install, from the Python running kura right now and the absolute
path of the config, so it never points at a folder that has moved since.
"""

import os
import plistlib
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from .config import Config

LABEL = "io.github.okue.kura"
PLIST = Path.home() / "Library" / "LaunchAgents" / f"{LABEL}.plist"
LOG = Path.home() / "Library" / "Logs" / "kura.log"


class ServiceError(Exception):
    pass


def require_macos() -> None:
    if sys.platform != "darwin":
        raise ServiceError("`kura service` uses launchd and only works on macOS")


def target() -> str:
    return f"gui/{os.getuid()}/{LABEL}"


def plist(config: Path, python: str = sys.executable) -> bytes:
    return plistlib.dumps(
        {
            "Label": LABEL,
            "ProgramArguments": [python, "-m", "kura", "serve", "--config", str(config)],
            "EnvironmentVariables": {
                "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                "HOME": str(Path.home()),
                "LANG": os.environ.get("LANG") or "en_US.UTF-8",
                "PYTHONUNBUFFERED": "1",
            },
            "RunAtLoad": True,
            "KeepAlive": True,
            "ThrottleInterval": 10,
            "ProcessType": "Background",
            "StandardOutPath": str(LOG),
            "StandardErrorPath": str(LOG),
        }
    )


def launchctl(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(["launchctl", *args], capture_output=True, text=True, check=False)
    if check and result.returncode != 0:
        raise ServiceError(f"launchctl {' '.join(args)} failed: {(result.stderr or result.stdout).strip()}")
    return result


def loaded() -> bool:
    return launchctl("print", target(), check=False).returncode == 0


def port_free(port: int) -> bool:
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def responds(port: int) -> str:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=3) as res:
            return f"HTTP {res.status}"
    except OSError as e:
        return f"no response ({e})"


def install(cfg: Config) -> str:
    require_macos()
    if cfg.source is None:
        raise ServiceError("the service needs a config file")
    if "/.cache/uv/" in sys.executable:
        raise ServiceError(
            f"kura is running from a temporary environment ({sys.executable}). "
            "Install it first (uv tool install kura, or uv tool install --editable . in a clone)"
        )
    if not loaded() and not port_free(cfg.port):
        raise ServiceError(f"port {cfg.port} is in use by another program (see: lsof -nP -iTCP:{cfg.port})")
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    LOG.parent.mkdir(parents=True, exist_ok=True)
    PLIST.write_bytes(plist(cfg.source))
    launchctl("bootout", target(), check=False)
    launchctl("bootstrap", f"gui/{os.getuid()}", str(PLIST))
    time.sleep(1)
    return f"installed {LABEL}: http://127.0.0.1:{cfg.port}/ ({responds(cfg.port)})\n  plist: {PLIST}\n  log:   {LOG}"


def uninstall() -> str:
    require_macos()
    launchctl("bootout", target(), check=False)
    PLIST.unlink(missing_ok=True)
    return f"uninstalled {LABEL}"


def restart() -> str:
    require_macos()
    launchctl("kickstart", "-k", target())
    return f"restarted {LABEL}"


def status(cfg: Config) -> str:
    require_macos()
    result = launchctl("print", target(), check=False)
    if result.returncode != 0:
        return f"{LABEL} is not installed (kura service install)"
    keys = ("state =", "pid =", "last exit code =")
    lines = [line.strip() for line in result.stdout.splitlines() if line.strip().startswith(keys)]
    return "\n".join([*lines, f"http://127.0.0.1:{cfg.port}/: {responds(cfg.port)}"])


def logs() -> None:
    os.execvp("tail", ["tail", "-n", "50", "-f", str(LOG)])
