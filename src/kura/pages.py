"""Small helpers shared by the pages kura renders: templates in assets/, breadcrumbs and the index page."""

import dataclasses
import html
import json
import re
from pathlib import Path

from . import index, urls
from .config import Config, Root
from .text import TEXT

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


def script_json(data: object) -> str:
    """JSON to put inside a <script>, where </ must not end it early."""
    return json.dumps(data, ensure_ascii=False).replace("</", "<\\/")


def index_data(cfg: Config) -> str:
    """The script that defines DATA (roots → folders → files) for index.js."""
    return f"const DATA = {script_json(index.build_index(cfg))};"


def index_page(data_script: str) -> str:
    """The index page around a <script> that defines DATA: inline under kura serve, a file in a static build."""
    return fill(
        asset("index.html"),
        BASE=urls.site().base,
        PLACEHOLDER=html.escape(TEXT["search_placeholder"]),
        TEXT=script_json(TEXT),
        SITE=script_json(dataclasses.asdict(urls.site())),
        DATA=data_script,
    )
