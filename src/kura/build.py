"""kura build: write the roots as a static site, for GitHub Pages or any web server.

The pages are the ones kura serve shows, rendered ahead of time:

    <out>/index.html, <out>/<root>/<dir>/index.html   the index (index.js picks the folder from the URL)
    <out>/<root>/note.md.html                         a note or report, rendered
    <out>/<root>/note.md.txt                          its source as text (the Source link)
    <out>/<root>/data.csv.txt                         text that browsers download (urls.TEXT_EXTS), as .txt
    <out>/<root>/anything else                        copied as is, note.md and data.csv too
    <out>/_kura/data.js                               the file list, shared by every index page
    <out>/_kura/search.json                           the text of every page, for full-text search
    <out>/_kura/assets/                               CSS and JS
    <out>/.nojekyll                                   GitHub Pages: serve the files as they are

A published site must not leak this machine: file:// links to files outside the roots are dropped, and the index
does not show where the roots are. Everything inside the roots is published, so build only what may be public.
"""

import json
import re
import shutil
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from . import index, pages, render_md, render_mdk, urls
from .config import Config, ConfigError
from .index import PAGE_KINDS

MARKER = ".kura-build"  # marks a folder that kura build wrote, so a rebuild may empty it
HREF_RE = re.compile(r'(\shref=")([^"]*)(")')
SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:")


@dataclass
class Result:
    pages: int = 0
    files: int = 0
    problems: list[str] = field(default_factory=list)  # .mdk reports that break the rules, and skipped files


def check_out(out: Path, cfg: Config) -> Path:
    """The output folder, resolved. Refuses one that would lose data or feed itself into the next build."""
    out = out.resolve()
    for r in cfg.roots:
        if out.is_relative_to(r.path):
            raise ConfigError(f"the output folder {out} is inside the root {r.name!r}; pick one outside the roots")
        if r.path.is_relative_to(out):
            raise ConfigError(f"the output folder {out} contains the root {r.name!r}; pick another one")
    if out.exists() and not out.is_dir():
        raise ConfigError(f"{out} is not a folder")
    if out.is_dir() and any(out.iterdir()) and not (out / MARKER).is_file():
        raise ConfigError(f"{out} is not empty and was not written by kura build; pick an empty or new folder")
    return out


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def static_href(href: str) -> str:
    """Point a relative link to a note or report at the page a static build writes for it.

    "../b.md#x" becomes "../b.md.html#x". Links with a scheme, absolute paths and fragments stay as they are.
    """
    if not href or href.startswith(("/", "#")) or SCHEME_RE.match(href):
        return href
    path, rest = re.match(r"([^?#]*)(.*)", href, re.S).groups()
    return urls.page_file(path) + rest


def static_links(page: str) -> str:
    """Point relative links to notes and reports (../b.md) at the pages this build writes (../b.md.html)."""
    return HREF_RE.sub(lambda m: m[1] + static_href(m[2]) + m[3], page)


def build(cfg: Config, out: Path, base: str = "/") -> Result:
    out = check_out(out, cfg)
    if out.is_dir():
        shutil.rmtree(out)  # check_out made sure it is an earlier build
    write(out / MARKER, "Written by kura build. The next build empties this folder.\n")
    write(out / ".nojekyll", "")
    shutil.copytree(pages.ASSETS, out / "_kura" / "assets", ignore=shutil.ignore_patterns("*.html"))
    shutil.copy2(pages.ASSETS / "favicon.svg", out / "favicon.svg")

    result = Result()
    with urls.use(urls.Site(urls.normalize_base(base), static=True)):
        # The file list is large; every folder's index page loads it from one file instead of carrying a copy.
        write(out / "_kura" / "data.js", pages.index_data(cfg) + "\n")
        index_html = pages.index_page(f'<script src="{urls.url("_kura/data.js")}"></script>')
        write(out / "index.html", index_html)
        for root in cfg.roots:
            if not root.path.is_dir():
                result.problems.append(f"{root.name}: {root.path} not found, skipped")
                continue
            linkers = index.linkers(root)  # once per root, not once per note
            folders = {PurePosixPath()}
            for p, rel in index.files(root):
                folders.update(PurePosixPath(rel).parents)
                target = out / root.name / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                try:
                    shutil.copyfile(p, target)
                except OSError as e:
                    result.problems.append(f"{root.name}/{rel}: {e.strerror}, skipped")
                    continue
                result.files += 1
                kind = PAGE_KINDS.get(p.suffix.lower())
                if kind == "md":
                    page, errors = render_md.page(p, rel, root, cfg, linkers), []
                elif kind == "mdk":
                    page, errors = render_mdk.render_page(p, rel, root)
                else:
                    if rel.lower().endswith(urls.TEXT_EXTS):  # the index links to the copy
                        shutil.copyfile(p, out / root.name / urls.text_file(rel))
                    continue
                shutil.copyfile(p, out / root.name / urls.text_file(rel))
                write(out / root.name / urls.page_file(rel), static_links(page))
                result.pages += 1
                result.problems += [f"{root.name}/{rel}:{line or '?'}: {msg}" for line, msg in errors]
            # The index again at every folder URL, so <base><root>/<dir>/ works on reload too.
            for folder in sorted(folders):
                target = out / root.name / folder / "index.html"
                if target.exists():  # the root has its own index.html there
                    rel = (folder / "index.html").as_posix()
                    result.problems.append(f"{root.name}/{rel}: the folder URL shows this file, not the index")
                else:
                    write(target, index_html)
        corpus = json.dumps(index.search_corpus(cfg), ensure_ascii=False, separators=(",", ":"))
        write(out / "_kura" / "search.json", corpus)
    return result
