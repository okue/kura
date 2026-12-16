"""Configuration: which folders (roots) to serve, and on which port.

The config file is TOML, by default at ``$XDG_CONFIG_HOME/kura/config.toml``::

    port = 8780

    [[roots]]
    name = "notes"          # optional: the URL prefix /notes/ (default: the folder name)
    path = "~/notes"
    ignore = ["Templates"]  # optional: folders to leave out, relative to the root
"""

import json
import os
import sys
import threading
import tomllib
from dataclasses import dataclass, replace
from pathlib import Path
from urllib.parse import quote

DEFAULT_PORT = 8780
# Skipped in every root, in addition to hidden folders such as .git, .venv and .obsidian.
SKIP_DIRS = frozenset({"node_modules", "__pycache__"})
# The first URL segment of these paths belongs to kura itself, so a root cannot be named after them.
RESERVED_NAMES = frozenset({"_kura", "favicon.ico", "favicon.svg", "index.html"})

EXAMPLE = """\
# kura configuration. See https://github.com/okue/kura#configuration
port = 8780

# One [[roots]] table per folder to serve.
{roots}"""


class ConfigError(Exception):
    """The configuration cannot be used as written."""


def expand(p: str | Path) -> Path:
    return Path(os.path.expanduser(str(p))).resolve()


def tilde(p: Path) -> str:
    """Shorten a path under the home directory to ~/..."""
    home = Path.home()
    return "~/" + p.relative_to(home).as_posix() if p.is_relative_to(home) else str(p)


def default_config_path() -> Path:
    if os.environ.get("KURA_CONFIG"):
        return expand(os.environ["KURA_CONFIG"])
    return expand(os.environ.get("XDG_CONFIG_HOME") or "~/.config") / "kura" / "config.toml"


def join(a: str, b: str) -> str:
    return f"{a}/{b}" if a else b


@dataclass(frozen=True)
class Root:
    """One served folder. Its files are at /<name>/<path relative to the folder>."""

    name: str
    path: Path
    ignore: tuple[str, ...] = ()

    def url(self, rel: str = "") -> str:
        return "/" + quote(self.name) + "/" + quote(rel)

    def ignored(self, rel_dir: str) -> bool:
        return any(rel_dir == i or rel_dir.startswith(i + "/") for i in self.ignore)

    def walk(self) -> list[tuple[Path, str]]:
        """(path, path relative to the root) for every file, leaving out hidden and ignored ones."""
        return self.scan()[0]

    def scan(self) -> tuple[list[tuple[Path, str]], dict[str, int]]:
        """The files, plus the mtime (ns) of every folder visited.

        Adding, removing or renaming an entry changes its folder's mtime, so the folder mtimes tell
        whether the list is still current. Each one is read before its folder is listed: a change made
        while listing then shows up as a changed mtime next time. Like os.walk, symlinked folders are
        not followed. Order: a folder's files, then its subfolders, each sorted by name.
        """
        files: list[tuple[Path, str]] = []
        mtimes: dict[str, int] = {}
        stack = [""]
        while stack:
            rel_dir = stack.pop()
            folder = os.path.join(self.path, rel_dir) if rel_dir else str(self.path)
            try:
                mtimes[folder] = os.stat(folder).st_mtime_ns
                with os.scandir(folder) as it:
                    entries = sorted(it, key=lambda e: e.name)
            except OSError:
                continue
            subdirs = []
            for e in entries:
                if e.name.startswith("."):
                    continue
                rel = join(rel_dir, e.name)
                try:
                    is_dir = e.is_dir()
                except OSError:
                    continue
                if not is_dir:
                    # A link to a file outside the root cannot be opened (see find), so do not list it either.
                    if not e.is_symlink() or Path(e.path).resolve().is_relative_to(self.path):
                        files.append((Path(e.path), rel))
                elif not e.is_symlink() and e.name not in SKIP_DIRS and not self.ignored(rel):
                    subdirs.append(rel)
            stack.extend(reversed(subdirs))
        return files, mtimes

    def find(self, rel: str) -> Path | None:
        """Map a URL path to a path in the root. None if it leaves the root or touches a hidden file."""
        parts = [p for p in rel.split("/") if p]
        if any(p.startswith(".") for p in parts):  # refuses both ".." and ".git"
            return None
        target = self.path.joinpath(*parts).resolve()  # also resolves symlinks that point outside
        return target if target.is_relative_to(self.path) else None


@dataclass(frozen=True)
class Config:
    roots: tuple[Root, ...] = ()
    port: int = DEFAULT_PORT
    source: Path | None = None  # the file this was read from

    def root(self, name: str) -> Root | None:
        return next((r for r in self.roots if r.name == name), None)


def make_roots(items: object, base: Path | None = None) -> tuple[Root, ...]:
    """Build roots from config tables ({name, path, ignore}) or plain paths.

    A missing name becomes the folder name. Relative paths are relative to base (the config file's folder).
    """
    if not isinstance(items, list):
        raise ConfigError("roots must be a list")
    roots: list[Root] = []
    seen: set[str] = set()
    for i, item in enumerate(items):
        if isinstance(item, (str, Path)):
            item = {"path": str(item)}
        if not isinstance(item, dict) or not item.get("path"):
            raise ConfigError(f"roots[{i}]: path is missing")
        path = Path(os.path.expanduser(str(item["path"])))
        path = ((base or Path.cwd()) / path).resolve()
        name = str(item.get("name") or path.name)
        if "name" not in item:  # only names kura made up get a number when they collide
            stem, n = name, 2
            while name in seen:
                name, n = f"{stem}-{n}", n + 1
        if not name or "/" in name or name.startswith((".", "_")) or name in RESERVED_NAMES:
            raise ConfigError(f"roots[{i}]: {name!r} cannot be used as a name")
        if name in seen:
            raise ConfigError(f"roots[{i}]: the name {name!r} is used twice")
        ignore = item.get("ignore") or []
        if not isinstance(ignore, list):
            raise ConfigError(f"roots[{i}]: ignore must be a list")
        seen.add(name)
        roots.append(Root(name, path, tuple(s for s in (str(x).strip("/") for x in ignore) if s)))
    return tuple(roots)


def load_config(path: Path, need_roots: bool = True) -> Config:
    try:
        with path.open("rb") as f:
            data = tomllib.load(f)
    except FileNotFoundError:
        raise ConfigError(f"{path} does not exist (create it with `kura init`)") from None
    except tomllib.TOMLDecodeError as e:
        raise ConfigError(f"{path}: not valid TOML: {e}") from None
    roots = make_roots(data.get("roots", []), path.parent)
    if need_roots and not roots:
        raise ConfigError(f"{path}: no [[roots]]")
    port = data.get("port", DEFAULT_PORT)
    if not isinstance(port, int) or isinstance(port, bool) or not 0 < port < 65536:
        raise ConfigError(f"{path}: port must be an integer from 1 to 65535")
    return Config(roots, port, path)


def example_config(roots: tuple[Root, ...] = ()) -> str:
    def table(name: str, path: str) -> str:
        # A JSON string is also a valid TOML basic string, so json.dumps does the quoting.
        return (
            f"[[roots]]\nname = {json.dumps(name, ensure_ascii=False)}\npath = {json.dumps(path, ensure_ascii=False)}\n"
        )

    body = "\n".join(table(r.name, tilde(r.path)) for r in roots)
    return EXAMPLE.format(roots=body or table("notes", "~/notes") + 'ignore = ["Templates"]\n')


class Settings:
    """The current configuration, read again whenever the file changes.

    If the file stops parsing, the previous configuration stays in use. Roots given on the command
    line replace the roots of the file; the port and language still come from the file if it exists.
    """

    def __init__(self, path: Path, roots: tuple[Root, ...] = ()):
        self.path = path
        self.roots = roots
        self.lock = threading.Lock()
        self.mtime = self._mtime()
        self.current = self._load()  # raises ConfigError if unusable at startup

    def _mtime(self) -> float | None:
        try:
            return self.path.stat().st_mtime
        except OSError:
            return None

    def _load(self) -> Config:
        if not self.roots:
            return load_config(self.path)
        base = load_config(self.path, need_roots=False) if self.path.exists() else Config()
        return replace(base, roots=self.roots)

    def get(self) -> Config:
        mtime = self._mtime()
        if mtime is None or mtime == self.mtime:
            return self.current
        with self.lock:
            if mtime != self.mtime:
                self.mtime = mtime
                try:
                    self.current = self._load()
                    print(f"kura: reloaded {self.path}", file=sys.stderr, flush=True)
                except ConfigError as e:
                    print(f"kura: keeping the previous config: {e}", file=sys.stderr, flush=True)
        return self.current
