"""Small helpers shared by the pages kura renders: templates in assets/ and breadcrumbs."""

import html
import re
from pathlib import Path

from .config import Root

ASSETS = Path(__file__).resolve().parent / "assets"


def asset(name: str) -> str:
    """Read a template from assets/. Read on every request, so edits show up without a restart."""
    return (ASSETS / name).read_text(encoding="utf-8")


def fill(template: str, **values: str) -> str:
    """Replace each __NAME__ once. Text inserted for one placeholder is never scanned for others."""
    return re.sub(r"__([A-Z]+)__", lambda m: values.get(m[1], m[0]), template)


def crumbs(root: Root, rel_dir: str) -> str:
    """Links for root / folder / subfolder ..."""
    out = [f'<a href="{root.url()}">{html.escape(root.name)}</a>']
    parts = [p for p in rel_dir.split("/") if p]
    for i, part in enumerate(parts):
        out.append(f'<a href="{root.url("/".join(parts[: i + 1]) + "/")}">{html.escape(part)}</a>')
    return '<span class="sep">/</span>'.join(out)
