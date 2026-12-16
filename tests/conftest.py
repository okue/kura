"""A small set of folders served by a real kura on a free port."""

import http.client
import threading
from pathlib import Path
from urllib.parse import quote

import pytest

from kura.config import Settings
from kura.server import Server

NOTE = """---
type: tip
tools: [claude-code]
tags: [hooks]
updated: 2026-12-01
---

Summary. [[調査メモ]] and [[missing note]]

```mermaid
graph TD; A-->B
```
"""

REPORT = """---
date: 2026-12-14
---

# Design **summary** <span class="badge ok">done</span>

<div style="color: red">styled</div>
"""


@pytest.fixture
def site(tmp_path: Path):
    vault = tmp_path / "vault"
    outside = tmp_path / "outside"
    for d in (vault / "Notes", vault / "Research", vault / ".git", vault / "Views", outside):
        d.mkdir(parents=True)
    (outside / "linked.html").write_text("<p>linked</p>", encoding="utf-8")
    (outside / "secret.html").write_text("<p>secret</p>", encoding="utf-8")
    (vault / "Notes" / "Hooks basics.md").write_text(NOTE, encoding="utf-8")
    (vault / "Notes" / "調査メモ.md").write_text(  # non-ASCII names must survive URL quoting
        f"# 調査メモ\n\n[[Hooks basics]], [report](../Research/20261215_report.html),"
        f" [outside](file://{outside / 'linked.html'})\n",
        encoding="utf-8",
    )
    (vault / "Research" / "20261215_report.html").write_text(
        "<html><head><title>Report</title><script>var NOTFOUND = 1;</script></head><body>about ZEBRA</body></html>",
        encoding="utf-8",
    )
    (vault / "Research" / "20261210_db.sqlite").write_bytes(b"SQLite format 3\0")
    (vault / "Research" / "design.mdk").write_text(REPORT, encoding="utf-8")
    (vault / ".git" / "config").write_text("[core]", encoding="utf-8")
    (vault / "Views" / "hidden.md").write_text("# hidden", encoding="utf-8")

    config = tmp_path / "config.toml"
    config.write_text(
        f'port = 8780\n\n[[roots]]\nname = "vault"\npath = "{vault}"\nignore = ["Views"]\n\n'
        f'[[roots]]\nname = "gone"\npath = "{tmp_path / "nope"}"\n',
        encoding="utf-8",
    )
    server = Server(Settings(config), "127.0.0.1", 0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield {"port": server.server_address[1], "tmp": tmp_path, "vault": vault, "outside": outside, "config": config}
    server.shutdown()
    server.server_close()


def get(site: dict, path: str, host: str | None = None, method: str = "GET"):
    """Send the path untouched, so .. and %2e reach the server as written."""
    conn = http.client.HTTPConnection("127.0.0.1", site["port"], timeout=5)
    conn.putrequest(method, path, skip_host=True)
    conn.putheader("Host", host or f"127.0.0.1:{site['port']}")
    conn.endheaders()
    res = conn.getresponse()
    body = res.read()
    conn.close()
    return res.status, dict(res.getheaders()), body


def text(site: dict, path: str) -> tuple[int, str]:
    status, _, body = get(site, path)
    return status, body.decode("utf-8")


def url(*parts: str) -> str:
    return "/" + "/".join(quote(p) for p in parts)
