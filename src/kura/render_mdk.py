"""Show an .mdk report in kura: the exported page (see mdk.py) plus a bar on top.

`kura export` refuses to write a report that breaks the rules. kura is for reading, so it shows the
page anyway, with the violations in a banner under the bar.
"""

import html
import re
import threading
from pathlib import Path

from . import mdk, pages, urls
from .config import Root
from .text import t

# The only things kura adds to an .mdk page. Report pages are light only, so these are too.
BAR_STYLE = """<style>
#kura-bar { display: flex; align-items: center; gap: 8px; padding: 6px 20px; background: #f6f8fa;
  border-bottom: 1px solid #d0d7de; color: #656d76;
  font: 13px/1.6 -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif; }
#kura-bar a { color: #656d76; text-decoration: none; }
#kura-bar a:hover { color: #2f6fb5; text-decoration: underline; }
#kura-bar .kura-brand { font-weight: 700; color: #1f2328; margin-right: 8px; }
#kura-bar .sep { margin: 0 6px; color: #d0d7de; }
#kura-bar .kura-spacer { flex: 1; }
#kura-errors { padding: 10px 20px; background: #fff5d6; border-bottom: 1px solid #e9c46a; color: #5c4400;
  font: 13px/1.6 -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif; }
#kura-errors ul { margin: 4px 0 0; padding-left: 20px; }
#kura-errors code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
@media print { #kura-bar, #kura-errors { display: none; } }
</style>"""


def bar_html(root: Root, rel: str, errors: list[tuple[int | None, str]]) -> str:
    bar = (
        '<div id="kura-bar">'
        f'<a class="kura-brand" href="{urls.url()}">kura</a>'
        f"<span>{pages.crumbs(root, rel.rpartition('/')[0])}</span>"
        '<span class="kura-spacer"></span>'
        f'<a href="{html.escape(urls.raw_url(f"{root.name}/{rel}"))}">{t("source")}</a>'
        "</div>"
    )
    if not errors:
        return bar
    items = ""
    for line, message in errors:
        where = f"<code>{t('line', n=line)}</code> " if line else ""
        items += f"<li>{where}{html.escape(message)}</li>"
    title = t("mdk_errors_one") if len(errors) == 1 else t("mdk_errors_many", n=len(errors))
    return f'{bar}<div id="kura-errors"><b>{title}</b> {html.escape(t("mdk_errors_hint"))}<ul>{items}</ul></div>'


def inject(page: str, head: str, body: str) -> str:
    """Put head before </head> and body right after <body>."""
    page, n = re.subn(r"</head\s*>", lambda m: head + m.group(0), page, count=1, flags=re.I)
    if not n:
        body = head + body
    page, n = re.subn(r"<body\b[^>]*>", lambda m: m.group(0) + body, page, count=1, flags=re.I)
    return page if n else body + page


def render_page(p: Path, rel: str, root: Root) -> tuple[str, list[tuple[int | None, str]]]:
    """The report with kura's bar (and the rule violations, if any), and the violations."""
    out, report = mdk.render(p)
    icon = f'<link rel="icon" href="{html.escape(urls.url("favicon.svg"))}" type="image/svg+xml">'
    return inject(out, icon + BAR_STYLE, bar_html(root, rel, report.errors)), report.errors


class MdkPages:
    """Rendered .mdk pages, reused until the file or the template changes."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.pages: dict[str, tuple[tuple, str]] = {}

    @staticmethod
    def _stamp(p: Path) -> tuple:
        st = p.stat()
        templates = tuple((pages.ASSETS / name).stat().st_mtime for name in (mdk.TEMPLATE, mdk.MERMAID))
        return st.st_mtime, st.st_size, templates

    def page(self, p: Path, rel: str, root: Root) -> str:
        key = self._stamp(p)
        hit = self.pages.get(str(p))
        if hit and hit[0] == key:
            return hit[1]
        out, _ = render_page(p, rel, root)
        with self.lock:
            self.pages[str(p)] = (key, out)
        return out
