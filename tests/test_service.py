import plistlib
from pathlib import Path

from kura import service


def test_plist_runs_this_python_with_the_config():
    data = plistlib.loads(service.plist(Path("/x/config.toml"), python="/venv/bin/python"))
    assert data["Label"] == service.LABEL
    assert data["ProgramArguments"] == ["/venv/bin/python", "-m", "kura", "serve", "--config", "/x/config.toml"]
    assert data["KeepAlive"] is True and data["RunAtLoad"] is True
    assert data["StandardOutPath"] == str(service.LOG)


def test_port_free():
    import socket

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        s.listen()
        assert not service.port_free(s.getsockname()[1])
