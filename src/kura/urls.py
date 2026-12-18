"""The URLs kura writes into its pages.

kura serve answers every URL itself. `kura build` writes the same pages as static files instead, for GitHub Pages
or any web server: the site may live under a prefix (GitHub Pages serves a project at /<repo>/), and a note
x.md becomes the file x.md.html. Every URL in a page goes through here, so both cases come out right.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from urllib.parse import quote

NOTE_EXTS = (".md", ".mdk")  # the files kura renders; a static build writes x.md as x.md.html


@dataclass(frozen=True)
class Site:
    base: str = "/"  # where the site starts; begins and ends with /
    static: bool = False  # written by kura build: no server behind the pages


SERVE = Site()
CURRENT: ContextVar[Site] = ContextVar("kura_site")


def site() -> Site:
    return CURRENT.get(SERVE)


@contextmanager
def use(s: Site) -> Iterator[None]:
    """Write the URLs of s inside the with block."""
    token = CURRENT.set(s)
    try:
        yield
    finally:
        CURRENT.reset(token)


def normalize_base(base: str) -> str:
    """ "kura", "/kura" and "/kura/" all mean /kura/."""
    parts = [p for p in base.split("/") if p]
    return "/" + "".join(p + "/" for p in parts)


def page_file(path: str) -> str:
    """The file a static build writes for path: x.md.html for a note or report, path itself for anything else."""
    return path + ".html" if path.lower().endswith(NOTE_EXTS) else path


def url(path: str = "") -> str:
    """The URL of a path in the site, such as "notes/a.md", "notes/dir/" or "_kura/assets/style.css"."""
    s = site()
    return s.base + quote(page_file(path) if s.static else path)


def source_file(path: str) -> str:
    """The file a static build writes the source of a note or report to: x.mdk.txt.

    GitHub Pages, for one, sends .mdk as application/octet-stream, which browsers download, and .txt as text.
    """
    return path + ".txt"


def raw_url(path: str) -> str:
    """The URL of the source of a note or report."""
    s = site()
    return s.base + quote(source_file(path)) if s.static else s.base + quote(path) + "?raw=1"
