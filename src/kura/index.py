"""Scanning the roots: the file list behind the index page, titles and dates, and full-text search."""

import datetime as dt
import html
import os
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

import yaml

from . import urls
from .config import Config, Root, tilde
from .urls import NOTE_EXTS

# The three formats kura lists and renders. Every other file is served as is.
PAGE_KINDS = {".md": "md", ".mdk": "mdk", ".html": "html", ".htm": "html"}

# ---------------------------------------------------------------- the file list
#
# Every request needs the list of files, so it is kept per root and checked against the folder
# mtimes (see Root.scan): a few thousand stat calls instead of walking every folder again.


# Some file systems advance mtimes only every few milliseconds, so a folder changed twice in one tick
# keeps its mtime. A list scanned that soon after a change is not trusted (git calls this "racy").
RACY_NS = 2_000_000_000


@dataclass
class Listing:
    files: list[tuple[Path, str]]
    mtimes: dict[str, int]
    racy: bool = False
    derived: dict[str, object] = field(default_factory=dict)  # values computed from files, see derived()

    def current(self) -> bool:
        if self.racy:
            return False
        try:
            return all(os.stat(d).st_mtime_ns == m for d, m in self.mtimes.items())
        except OSError:
            return False


_listings: dict[Root, Listing] = {}


def listing(root: Root) -> Listing:
    hit = _listings.get(root)
    if hit is not None and hit.current():
        return hit
    now = time.time_ns()
    found, mtimes = root.scan()
    _listings[root] = new = Listing(found, mtimes, racy=any(now - m < RACY_NS for m in mtimes.values()))
    if hit is not None:
        _forget(root, {str(p) for p, _ in found})
    return new


def files(root: Root) -> list[tuple[Path, str]]:
    """Root.walk(), reused while no folder in the root has changed."""
    return listing(root).files


def derived[T](root: Root, name: str, fn: Callable[[list[tuple[Path, str]]], T]) -> T:
    """fn(files of the root), computed once per file list."""
    lst = listing(root)
    if name not in lst.derived:
        lst.derived[name] = fn(lst.files)
    return lst.derived[name]  # type: ignore[return-value]


# ---------------------------------------------------------------- reading and caching

_cache: dict[tuple[str, str], tuple[tuple[int, int], object]] = {}


def cached[T](kind: str, p: Path, fn: Callable[[Path], T]) -> T:
    """Reuse fn(p) until the file's mtime or size changes."""
    st = p.stat()
    stamp = (st.st_mtime_ns, st.st_size)
    key = (kind, str(p))
    hit = _cache.get(key)
    if hit and hit[0] == stamp:
        return hit[1]  # type: ignore[return-value]
    value = fn(p)
    _cache[key] = (stamp, value)
    return value


def _forget(root: Root, alive: set[str]) -> None:
    """Drop cached values of files that left the root, so memory does not grow with every rename."""
    prefix = str(root.path) + os.sep
    for key in list(_cache):
        if key[1].startswith(prefix) and key[1] not in alive:
            _cache.pop(key, None)


def read_text(p: Path) -> str:
    return p.read_text(encoding="utf-8", errors="replace")


# ---------------------------------------------------------------- front matter

# libyaml (C) when PyYAML was built with it: about ten times faster than the pure Python loader.
YAML_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


def load_yaml(text: str) -> object:
    return yaml.load(text, Loader=YAML_LOADER)


FRONT_MATTER_RE = re.compile(r"\A---[ \t]*\r?\n(.*?)^---[ \t]*(?:\r?\n|\Z)", re.S | re.M)


def split_front_matter(text: str) -> tuple[dict, str]:
    """Return (YAML front matter as a dict, the rest). Broken YAML counts as no front matter."""
    m = FRONT_MATTER_RE.match(text)
    if not m:
        return {}, text
    try:
        meta = load_yaml(m.group(1))
    except yaml.YAMLError:
        meta = None
    return (meta if isinstance(meta, dict) else {}), text[m.end() :]


def as_str(v: object) -> str:
    if v is None:
        return ""
    if isinstance(v, (dt.date, dt.datetime)):
        return v.isoformat()
    return str(v).strip()


def as_list(v: object) -> list[str]:
    if isinstance(v, list):
        return [s for s in (as_str(x) for x in v) if s]
    s = as_str(v)
    return [s] if s else []


# ---------------------------------------------------------------- titles and dates

TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.S | re.I)
H1_RE = re.compile(r"<h1[^>]*>(.*?)</h1>", re.S | re.I)
TAG_RE = re.compile(r"<[^>]+>")
MD_HEADING_RE = re.compile(r"#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$")
MD_ATTR_SPAN_RE = re.compile(r"\[([^\]]*)\]\{[^}]*\}")  # .mdk's [text]{.ok}
MD_LINE_MARK_RE = re.compile(
    r"(?m)^[ \t]*(?:(?:>[ \t]*)+(?:\[![\w-]+\][+-]?[ \t]*)?|#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?)"
)
MD_TABLE_RULE_RE = re.compile(r"(?m)^[ \t]*\|?(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*(?::?-+:?)?[ \t]*$")
MD_EMPHASIS_RE = re.compile(r"\*\*|__|`+")
NAME_DATE_RE = re.compile(r"^(\d{4})-?(\d{2})-?(\d{2})(?!\d)")


def clean(fragment: str) -> str:
    """HTML fragment → plain text on one line."""
    return re.sub(r"\s+", " ", html.unescape(TAG_RE.sub("", fragment))).strip()


def html_title(p: Path) -> str:
    head = p.read_bytes()[:65536].decode("utf-8", errors="replace")
    for rx in (TITLE_RE, H1_RE):
        m = rx.search(head)
        if m and clean(m.group(1)):
            return clean(m.group(1))
    return ""


def md_heading(body: str) -> str:
    """The text of the first `# heading`, skipping code blocks."""
    fence = False
    for line in body.splitlines():
        if line.lstrip().startswith(("```", "~~~")):
            fence = not fence
            continue
        m = None if fence else MD_HEADING_RE.match(line)
        if m:
            text = clean(MD_ATTR_SPAN_RE.sub(r"\1", m.group(1)))
            return text.replace("**", "").replace("`", "")
    return ""


def name_date(name: str) -> str:
    """The date a file name starts with (20261215_x.html, 2026-12-15-x.md), as YYYY-MM-DD."""
    m = NAME_DATE_RE.match(name)
    if m and 1 <= int(m[2]) <= 12 and 1 <= int(m[3]) <= 31:
        return f"{m[1]}-{m[2]}-{m[3]}"
    return ""


def page_info(p: Path) -> dict:
    """What the index shows for one md / mdk / html file."""
    kind = PAGE_KINDS[p.suffix.lower()]
    st = p.stat()
    meta: dict = {}
    if kind == "html":
        title = html_title(p) or p.name
    else:
        meta, body = split_front_matter(read_text(p))
        # Like Obsidian, a note's title is its file name. A report's title is its first heading.
        title = p.stem if kind == "md" else (md_heading(body) or p.stem)
    meta_date = next((as_str(meta[k])[:10] for k in ("updated", "date", "created") if as_str(meta.get(k))), "")
    return {
        "kind": kind,
        "title": title,
        "date": name_date(p.name) or meta_date or dt.date.fromtimestamp(st.st_mtime).isoformat(),
        "mtime": st.st_mtime,
        "type": as_str(meta.get("type")),
        "tags": as_list(meta.get("tags")),
    }


# ---------------------------------------------------------------- the index


def build_index(cfg: Config) -> dict:
    """root → folders → files. Files in a folder are newest first."""
    roots = []
    for root in cfg.roots:
        # A static build is published: it must not show where the roots are on this machine.
        path = "" if urls.site().static else tilde(root.path)
        entry = {"name": root.name, "path": path, "missing": not root.path.is_dir(), "folders": []}
        roots.append(entry)
        if entry["missing"]:
            continue
        folders: dict[str, dict] = {}
        for p, rel in files(root):
            folder, _, name = rel.rpartition("/")
            f = folders.setdefault(folder, {"dir": folder, "pages": [], "others": []})
            ext = p.suffix.lower()
            try:
                if ext in PAGE_KINDS:
                    info = cached("info", p, page_info)
                    f["pages"].append({**info, "path": f"{root.name}/{rel}", "name": name, "href": root.url(rel)})
                else:
                    size = p.stat().st_size
                    f["others"].append(
                        {
                            "path": f"{root.name}/{rel}",
                            "name": name,
                            "href": root.url(rel),
                            "ext": ext.lstrip("."),
                            "size": size,
                        }
                    )
            except OSError:  # deleted while scanning
                continue
        for f in folders.values():
            f["pages"].sort(key=lambda x: (x["date"], x["mtime"]), reverse=True)
        entry["folders"] = [folders[k] for k in sorted(folders)]
    return {"roots": roots}


# ---------------------------------------------------------------- search


def plain_text(p: Path) -> str:
    """The searchable text: HTML without tags, Markdown without front matter and link syntax."""
    raw = read_text(p)
    ext = p.suffix.lower()
    if ext in (".html", ".htm"):
        raw = re.sub(r"(?is)<(script|style)\b.*?</\1\s*>", " ", raw)
        raw = html.unescape(TAG_RE.sub(" ", raw))
    else:
        raw = split_front_matter(raw)[1]
        raw = re.sub(r"!?\[\[([^\]|]*\|)?([^\]]*)\]\]", r"\2", raw)  # [[name|alias]] → alias
        raw = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", raw)  # [text](url) → text
        if ext == ".mdk":
            raw = TAG_RE.sub(" ", MD_ATTR_SPAN_RE.sub(r"\1", raw))
        raw = MD_LINE_MARK_RE.sub("", raw)  # headings, quotes, callouts and list markers
        raw = MD_TABLE_RULE_RE.sub("", raw).replace("|", " ")
        raw = MD_EMPHASIS_RE.sub("", raw)
    return re.sub(r"\s+", " ", raw).strip()


def search_corpus(cfg: Config) -> list[dict]:
    """The plain text of every page: what search() looks through, and what a static build searches in the browser."""
    out = []
    for root in cfg.roots:
        if not root.path.is_dir():
            continue
        for p, rel in files(root):
            if p.suffix.lower() not in PAGE_KINDS:
                continue
            try:
                out.append({"path": f"{root.name}/{rel}", "text": cached("plain", p, plain_text)})
            except OSError:
                continue
    return out


def search(cfg: Config, q: str) -> list[dict]:
    """Files in any root whose text contains every word of q, ignoring case.

    index.js does the same for a static build (searchCorpus); keep the two alike.
    """
    terms = [t for t in q.lower().split() if t]
    if not terms:
        return []
    results = []
    for doc in search_corpus(cfg):
        text = doc["text"]
        low = text.lower()
        if not all(t in low for t in terms):
            continue
        i = low.find(terms[0])
        start = max(0, i - 40)
        snippet = ("…" if start else "") + text[start : i + 100] + ("…" if i + 100 < len(text) else "")
        results.append({"path": doc["path"], "snippet": snippet})
    return results


# ---------------------------------------------------------------- file:// links

FILE_LINK_RE = re.compile(r"file://(/[^\s)>\"'\]`]+)")


def file_links(p: Path) -> frozenset[str]:
    return frozenset(unquote(m.group(1)) for m in FILE_LINK_RE.finditer(read_text(p)))


def local_link_targets(cfg: Config) -> set[str]:
    """Files that notes (.md) link to with file://. Only these can be opened through /_kura/local."""
    found: set[str] = set()
    for root in cfg.roots:
        if not root.path.is_dir():
            continue
        for p, _ in files(root):
            if p.suffix.lower() == ".md":
                found |= cached("file_links", p, file_links)
    return found


# ---------------------------------------------------------------- links between notes

WIKILINK_RE = re.compile(r"!?\[\[([^\]|#\n]+)")
LINK_URL_RE = re.compile(r"""\]\(\s*<?([^)\s>]+)|\b(?:href|src)\s*=\s*["']([^"']+)""")


def link_names(p: Path) -> frozenset[str]:
    """The names a note links to: the last part of every [[wikilink]] and link URL.

    [[Note]] and [[Note.md]] both give "Note"; ./img/a.png gives "a.png". Backlinks compare these
    with file names, the way wikilinks are resolved (folders do not matter).
    """
    text = read_text(p)
    names: set[str] = set()
    for m in WIKILINK_RE.finditer(text):
        name = m.group(1).strip().rsplit("/", 1)[-1]
        stem, ext = os.path.splitext(name)
        names.add(stem if ext.lower() in NOTE_EXTS else name)
    for m in LINK_URL_RE.finditer(text):
        path = unquote(urlsplit(m.group(1) or m.group(2)).path)
        if path:
            names.add(path.rsplit("/", 1)[-1])
    return frozenset(names)


def linkers(root: Root) -> dict[str, list[str]]:
    """Link name → the notes in the root that link to it, in file order. Reads the links of every note."""
    out: dict[str, list[str]] = {}
    for q, other in files(root):
        if q.suffix.lower() in NOTE_EXTS:
            try:
                names = cached("links", q, link_names)
            except OSError:
                continue
            for name in names:
                out.setdefault(name, []).append(other)
    return out


def backlinks(root: Root, rel: str, by_name: dict[str, list[str]] | None = None) -> list[str]:
    """Notes in the same root that link to rel, by [[name]] or by a link to its file name.

    by_name is linkers(root). A caller that renders many pages at once (kura build) reads it once and passes it.
    """
    p = Path(rel)
    keys = {p.name, p.stem} if p.suffix.lower() in NOTE_EXTS else {p.name}
    by_name = linkers(root) if by_name is None else by_name
    found = {other for key in keys for other in by_name.get(key, ()) if other != rel}
    if len(found) < 2:
        return list(found)
    order = derived(root, "order", lambda fs: {r: i for i, (_, r) in enumerate(fs)})
    return sorted(found, key=order.__getitem__)


# ---------------------------------------------------------------- warming up


def warm(cfg: Config) -> None:
    """Fill the caches in the background at startup, so the first index and search are fast too."""
    build_index(cfg)
    search(cfg, "\0")


def local_url(cfg: Config, path: Path) -> str | None:
    """The kura URL of a local file: its URL in a root if it is in one, otherwise /_kura/local.

    None in a static build (kura build): there is no server to hand out files outside the roots.
    """
    resolved = path.resolve()
    for root in cfg.roots:
        if resolved.is_relative_to(root.path):
            return root.url(resolved.relative_to(root.path).as_posix())
    if urls.site().static:
        return None
    return urls.url("_kura/local") + "?p=" + quote(str(path))
