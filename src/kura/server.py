"""The HTTP server: routing, the index page, and serving files from the roots.

URLs:
    /                    the index of every root
    /<root>/<dir>/       the index of one folder and everything under it
    /<root>/note.md      a Markdown note rendered as HTML
    /<root>/report.mdk   an .mdk report rendered as HTML
    ?raw=1               the source of a .md or .mdk file
    /<root>/anything     any other file, as is
    /_kura/...           kura's own assets and JSON API
"""

import html
import json
import mimetypes
import shutil
import traceback
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

from . import __version__, index, pages, render_md, render_mdk
from .config import Config, Settings
from .text import TEXT as UI_TEXT

TEXT = "text/plain; charset=utf-8"
HTML = "text/html; charset=utf-8"
JSON = "application/json; charset=utf-8"
LOOPBACK = frozenset({"127.0.0.1", "localhost", "::1"})
# Shown in the browser; everything else that is not text, an image or media is downloaded.
INLINE_TYPES = ("application/pdf", "application/json", "application/javascript", "application/xml")


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, settings: Settings, host: str, port: int):
        super().__init__((host, port), Handler)
        self.settings = settings
        self.mdk_pages = render_mdk.MdkPages()


class Handler(BaseHTTPRequestHandler):
    server: Server
    server_version = f"kura/{__version__}"

    def do_GET(self) -> None:
        self.handle_request(head=False)

    def do_HEAD(self) -> None:
        self.handle_request(head=True)

    def handle_request(self, head: bool) -> None:
        self.head_only = head
        try:
            if not self.host_ok():
                return self.send(403, "Refused: the Host header is not 127.0.0.1 or localhost.", TEXT)
            self.route()
        except BrokenPipeError, ConnectionResetError:
            pass
        except Exception:  # report any bug as a 500 instead of dropping the connection
            traceback.print_exc()
            self.send(500, "kura hit an error:\n\n" + traceback.format_exc(), TEXT)

    def host_ok(self) -> bool:
        """When listening on loopback, accept only loopback Host headers.

        Otherwise a web page could point its own domain at 127.0.0.1 (DNS rebinding) and read your notes.
        """
        if self.server.server_address[0] not in LOOPBACK:
            return True  # listening elsewhere means serving other machines on purpose
        return (urlsplit("//" + self.headers.get("Host", "")).hostname or "") in LOOPBACK

    # ------------------------------------------------------------ routing

    def route(self) -> None:
        url = urlsplit(self.path)
        query = parse_qs(url.query, keep_blank_values=True)
        path = unquote(url.path)
        cfg = self.server.settings.get()

        if path in ("/favicon.svg", "/favicon.ico"):  # pages served as is ask for /favicon.ico too
            return self.serve_file(pages.ASSETS / "favicon.svg")
        if path in ("/", "/index.html"):
            return self.send(200, index_page(cfg), HTML)
        if path.startswith("/_kura/"):
            return self.route_kura(path.removeprefix("/_kura/"), query, cfg)

        name, slash, rel = path.lstrip("/").partition("/")
        root = cfg.root(name)
        if root is None:
            return self.not_found(f"no root named {name!r}")
        if not slash:
            return self.redirect(root.url())
        target = root.find(rel)
        if target is None:
            return self.not_found(rel)
        if target.is_dir():
            if not path.endswith("/"):
                return self.redirect(url.path + "/")
            return self.send(200, index_page(cfg), HTML)  # index.js shows the folder named by the URL
        if not target.is_file():
            return self.not_found(rel)

        rel = target.relative_to(root.path).as_posix()
        ext = target.suffix.lower()
        if ext in (".md", ".mdk") and "raw" in query:
            return self.send(200, index.read_text(target), TEXT)
        if ext == ".md":
            return self.send(200, render_md.page(target, rel, root, cfg), HTML)
        if ext == ".mdk":
            return self.send(200, self.server.mdk_pages.page(target, rel, root), HTML)
        return self.serve_file(target)

    def route_kura(self, sub: str, query: dict[str, list[str]], cfg: Config) -> None:
        if sub == "api/index":
            return self.send(200, json.dumps(index.build_index(cfg), ensure_ascii=False), JSON)
        if sub == "api/search":
            q = (query.get("q") or [""])[0]
            return self.send(200, json.dumps({"results": index.search(cfg, q)}, ensure_ascii=False), JSON)
        if sub == "local":
            local = (query.get("p") or [""])[0]
            target = Path(local)
            if local not in index.local_link_targets(cfg) or not target.is_file():
                return self.not_found(f"{local} (only files that a note links to with file:// can be opened)")
            if target.suffix.lower() in (".md", ".mdk"):
                return self.send(200, index.read_text(target), TEXT)
            return self.serve_file(target)
        if sub.startswith("assets/"):
            name = sub.removeprefix("assets/")
            target = pages.ASSETS / name
            if "/" in name or name.startswith(".") or not target.is_file():
                return self.not_found(sub)
            return self.serve_file(target)
        return self.not_found(sub)

    # ------------------------------------------------------------ responses

    def serve_file(self, target: Path) -> None:
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        inline = ctype.startswith(("text/", "image/", "audio/", "video/")) or ctype in INLINE_TYPES
        if ctype.startswith("text/") or ctype in ("image/svg+xml", "application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        headers = {"Content-Length": str(target.stat().st_size)}
        if not inline:  # e.g. sqlite files
            headers["Content-Disposition"] = f"attachment; filename*=UTF-8''{quote(target.name)}"
        self.start(200, ctype, headers)
        if not self.head_only:
            with target.open("rb") as f:
                shutil.copyfileobj(f, self.wfile)

    def not_found(self, what: str) -> None:
        self.send(404, f"Not found: {what}", TEXT)

    def send(self, status: int, body: str | bytes, ctype: str) -> None:
        data = body.encode("utf-8") if isinstance(body, str) else body
        self.start(status, ctype, {"Content-Length": str(len(data))})
        if not self.head_only:
            self.wfile.write(data)

    def start(self, status: int, ctype: str, headers: dict[str, str]) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-cache")  # files change while you read them
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()

    def redirect(self, location: str) -> None:
        self.send_response(HTTPStatus.FOUND)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()


def index_page(cfg: Config) -> str:
    # The data goes into a <script>, so </ must not end it early.
    data = json.dumps(index.build_index(cfg), ensure_ascii=False).replace("</", "<\\/")
    text = json.dumps(UI_TEXT, ensure_ascii=False).replace("</", "<\\/")
    placeholder = html.escape(UI_TEXT["search_placeholder"])
    return pages.fill(pages.asset("index.html"), PLACEHOLDER=placeholder, DATA=data, TEXT=text)
