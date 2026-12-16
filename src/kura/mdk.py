"""mdk ("markdown kura"): Markdown reports with a fixed look, rendered as one self-contained HTML file.

An .mdk file is GitHub-flavored Markdown plus a few extensions:

- YAML front matter with ``date`` and ``meta`` (a short line under the title)
- Obsidian-style callouts: ``> [!note] Title``, folded with ``[!note]-``
- attribute spans in tables: ``[text]{.bad}`` colors a cell, ``[A]{.key}`` in the first cell bolds the row
- a fixed set of raw-HTML parts (badges, cards, pins, two columns, hand-drawn SVG, ...)
- mermaid diagrams that use color names only

Authors never write CSS. The look comes from the template (assets/mdk.html) alone, and the checks
below reject anything that would change it: style attributes, classes the template does not define,
colors and shapes in mermaid, links that only work on the author's machine (file://), and so on.

The .mdk source is embedded in the HTML, so an exported report can be turned back into .mdk.
The writing guide for authors (people and coding agents) is skills/kura/SKILL.md.
"""

import base64
import html
import json
import re
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote

import yaml
from markdown_it import MarkdownIt
from markdown_it.token import Token
from mdit_py_plugins.attrs import attrs_plugin
from mdit_py_plugins.footnote import footnote_plugin
from mdit_py_plugins.front_matter import front_matter_plugin

from . import pages

TEMPLATE = "mdk.html"
MERMAID = "mdk-mermaid.html"

# The source travels inside the HTML. Reports exported by md-report, kura's predecessor, used the old id.
SOURCE_ID = "kura-source"
SOURCE_TAG = re.compile(r'<script type="application/json" id="(?:kura-source|md-report-source)">(.*?)</script>', re.S)

# Callout types → color class. The type names are Obsidian's, so notes can be pasted as they are.
CALLOUT_GROUPS = {
    "info": ["note", "info", "abstract", "summary", "tldr", "todo", "example", "quote", "cite"],
    "ok": ["tip", "hint", "important", "success", "check", "done"],
    "ask": ["question", "help", "faq"],
    "warn": ["warning", "caution", "attention"],
    "bad": ["danger", "error", "failure", "fail", "missing", "bug"],
}
CALLOUT_GROUP_OF = {kind: group for group, kinds in CALLOUT_GROUPS.items() for kind in kinds}
CALLOUT_HEAD = re.compile(r"^\[!([A-Za-z-]+)\]([+-]?)[ \t]*(.*)$")

# Raw HTML that authors may use. The allowed classes come from the parts section of the template.
ALLOWED_TAGS = {
    *("div", "span", "p", "br", "b", "strong", "i", "em", "code", "small", "sub", "sup", "kbd", "a", "img"),
    *("ul", "ol", "li", "details", "summary", "table", "thead", "tbody", "tr", "th", "td", "audio"),
    *("svg", "g", "rect", "circle", "ellipse", "line", "path", "polyline", "polygon", "text", "tspan", "title"),
}
# No attributes that decide the look (style, fill, color, ...).
ALLOWED_ATTRS = {
    *("class", "id", "href", "src", "alt", "title", "rowspan", "colspan", "open", "role", "aria-label"),
    *("aria-hidden", "controls", "preload"),
    *("xmlns", "viewbox", "width", "height", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry"),
    *("d", "points", "transform", "text-anchor"),
}
PARTS_RE = re.compile(r"/\* parts \*/(.*?)/\* /parts \*/", re.S)

# Links must work for every reader: http(s), mailto or a relative path. Not file:// and the like.
LINK_SCHEMES = {"http", "https", "mailto"}
LINK_SCHEME = re.compile(r"^\s*([a-zA-Z][\w+.-]*):")

# --embed replaces relative audio and image paths with the file contents (data: URLs).
MEDIA_SRC = re.compile(r"""(<(?:audio|img|source|video)\b[^>]*?\bsrc=)(["'])(.*?)\2""", re.S)
MEDIA_TYPES = {
    **{".wav": "audio/wav", ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".mp4": "video/mp4"},
    **{".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif"},
    **{".webp": "image/webp", ".svg": "image/svg+xml"},
}

# Mermaid colors are derived from the template's colors (assets/mdk-mermaid.html). Diagrams name them only.
MERMAID_COLORS = ("info", "ok", "ask", "warn", "bad", "key")
MERMAID_STYLE = re.compile(r"^[ \t]*(?:style|classDef|linkStyle)\b.*|%%\{.*|^[ \t]*rect[ \t]+rgba?\(.*", re.M)
MERMAID_CLASS_LINE = re.compile(r"^[ \t]*class[ \t]+\S+[ \t]+(\S+)[ \t]*$", re.M)
MERMAID_CLASS_INLINE = re.compile(r":::([\w-]+)")
MERMAID_WITH_CLASSES = re.compile(r"^\s*(?:flowchart|graph|stateDiagram)")

BADGE_OPEN = re.compile(r'<span\s+class="badge\b')
PIN_OPEN = re.compile(r'<span\s+class="pin\b')

# Cell colors ([text]{.bad}) and row emphasis ([A]{.key} in the first cell) only work inside tables.
CELL_TONES = {"info", "ok", "ask", "warn", "bad"}

MESSAGES = {
    "link": "Link {url!r} is not allowed. Use http(s), mailto or a relative path (./other.html)",
    "tag": "<{tag}> is not allowed. The look comes from the template; draw with mermaid or the SVG parts",
    "attr": "<{tag}>: the attribute {name} is not allowed. Use the classes of the parts for the look",
    "class": "Class {cls!r} is not a part. Available: {classes}",
    "callout": "There is no callout type [!{kind}]. Available: {kinds}",
    "span_attrs": "[text]{{...}} takes classes only ({attrs} not allowed)",
    "tone_outside_cell": "Colors such as [text]{{.bad}} and key only work in table cells. Use a badge in text",
    "key_not_first": "key (row emphasis) goes in the first cell of a row",
    "mermaid_style": "Do not set colors or shapes in mermaid ({snippet}). Color a node by name with"
    " `class name bad` or `name:::bad` (flowchart, stateDiagram). Colors: {names}",
    "mermaid_color": "There is no mermaid color {name!r}. Colors: {names}",
    "h1_count": "Write exactly one h1 (# Title); found {n}",
    "h1_first": "Put the h1 (# Title) right after the front matter, before any text",
    "heading_skip": "The headings jump from h{a} to h{b}",
    "front_matter": "The front matter (between the --- lines) must be YAML key: value pairs",
    "embed_missing": "--embed: {url} cannot be embedded (file not found)",
    "embed_type": "--embed: {url} cannot be embedded (unsupported type)",
    "toc": "Contents",
    "details": "Details",
}


def msg(key: str, **values: object) -> str:
    return MESSAGES[key].format(**values)


@dataclass
class Report:
    """Problems found while rendering one file, as (line or None, message)."""

    errors: list[tuple[int | None, str]] = field(default_factory=list)

    def error(self, token: Token | None, key: str, offset: int = 0, **values: object) -> None:
        line = token.map[0] + 1 + offset if token is not None and token.map else None
        self.errors.append((line, msg(key, **values)))


def allowed_classes(template: str) -> set[str]:
    """The classes defined between /* parts */ and /* /parts */ in the template."""
    m = PARTS_RE.search(template)
    parts_css = re.sub(r"/\*.*?\*/", "", m.group(1) if m else "", flags=re.S)
    return set(re.findall(r"\.([a-z][\w-]*)", parts_css))


def bad_link(url: str | None) -> bool:
    m = LINK_SCHEME.match(url or "")
    return bool(m and m.group(1).lower() not in LINK_SCHEMES)


def plain_text(children: list[Token] | None) -> str:
    """The text of a heading. Badges are left out of the TOC, the id and <title>."""
    out, in_badge = [], False
    for c in children or []:
        if c.type == "html_inline":
            if BADGE_OPEN.match(c.content):
                in_badge = True
            elif in_badge and c.content.startswith("</span"):
                in_badge = False
        elif not in_badge and c.type in ("text", "code_inline"):
            out.append(c.content)
    return re.sub(r"\s+", " ", "".join(out)).strip()


def heading_pin(children: list[Token] | None) -> str | None:
    """The number of a pin (<span class="pin">2</span>) at the start of a heading. The TOC shows it too."""
    c = children or []
    if len(c) >= 2 and c[0].type == "html_inline" and PIN_OPEN.match(c[0].content) and c[1].type == "text":
        return c[1].content.strip()
    return None


def callout_rule(state) -> None:
    """Turn `> [!type] Title` blockquotes into callouts, as Obsidian does. Types are checked after parsing."""
    tokens = state.tokens
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        m = None
        if tok.type == "blockquote_open" and tokens[i + 1].type == "paragraph_open":
            first, _, rest = tokens[i + 2].content.partition("\n")
            m = CALLOUT_HEAD.match(first)
        if m:
            kind, fold, title = m.group(1).lower(), m.group(2), m.group(3).strip()
            close = next(
                k
                for k in range(i + 1, len(tokens))
                if tokens[k].type == "blockquote_close" and tokens[k].level == tok.level
            )
            tag = "details" if fold else "div"
            tok.type, tok.tag, tok.meta = "callout_open", tag, {"kind": kind}
            tokens[close].type, tokens[close].tag = "callout_close", tag
            tok.attrs = {"class": f"callout {CALLOUT_GROUP_OF.get(kind, 'info')}"}
            if fold == "+":
                tok.attrs["open"] = ""
            if rest.strip():
                tokens[i + 2].content = rest
            else:
                del tokens[i + 1 : i + 4]
            title = title or (msg("details") if fold else "")
            if title:
                title_tag = "summary" if fold else "div"
                tokens[i + 1 : i + 1] = [
                    Token("callout_title_open", title_tag, 1, attrs={"class": "callout-title"}, block=True),
                    Token("inline", "", 0, content=title, children=[]),
                    Token("callout_title_close", title_tag, -1, block=True),
                ]
        i += 1


class _TagChecker(HTMLParser):
    """Split raw HTML into tags and attributes and collect what is not allowed. Text is not looked at."""

    def __init__(self, classes: set[str]):
        super().__init__()
        self.classes = classes
        self.problems: list[tuple[str, dict]] = []

    def handle_starttag(self, tag, attrs):
        if tag not in ALLOWED_TAGS:
            self.problems.append(("tag", {"tag": tag}))
            return
        for name, value in attrs:
            if name in ("href", "src") and bad_link(value):
                self.problems.append(("link", {"url": value}))
            elif name not in ALLOWED_ATTRS:
                self.problems.append(("attr", {"tag": tag, "name": name}))
            elif name == "class":
                for cls in (value or "").split():
                    if cls not in self.classes:
                        self.problems.append(("class", {"cls": cls, "classes": ", ".join(sorted(self.classes))}))

    handle_startendtag = handle_starttag


def check_html(tokens: list[Token], classes: set[str], rep: Report) -> None:
    """Check the raw HTML an author wrote, footnotes included."""
    for tok in tokens:
        if tok.type == "html_block":
            sources = [tok.content]
        else:
            sources = [c.content for c in tok.children or [] if c.type == "html_inline"]
        for src in sources:
            checker = _TagChecker(classes)
            checker.feed(src)
            for key, values in checker.problems:
                rep.error(tok, key, **values)


def check_callouts(tokens: list[Token], rep: Report) -> None:
    for tok in tokens:
        if tok.type == "callout_open" and tok.meta["kind"] not in CALLOUT_GROUP_OF:
            rep.error(tok, "callout", kind=tok.meta["kind"], kinds=", ".join(sorted(CALLOUT_GROUP_OF)))


def check_spans(tokens: list[Token], classes: set[str], rep: Report) -> None:
    """[text]{.class} spans: classes of the parts only. Colors and key only work in table cells."""
    col = -1
    for i, tok in enumerate(tokens):
        if tok.type == "tr_open":
            col = -1
        elif tok.type in ("td_open", "th_open"):
            col += 1
        if tok.type != "inline":
            continue
        in_cell = i > 0 and tokens[i - 1].type in ("td_open", "th_open")
        for c in tok.children or []:
            if c.type != "span_open":
                continue
            extra = sorted(set(c.attrs) - {"class"})
            if extra:
                rep.error(tok, "span_attrs", attrs=", ".join(extra))
            span_classes = set(str(c.attrs.get("class", "")).split())
            for cls in sorted(span_classes - classes):
                rep.error(tok, "class", cls=cls, classes=", ".join(sorted(classes)))
            if span_classes & {"badge", "miss"}:  # these color themselves, not the cell, so they work anywhere
                continue
            if span_classes & (CELL_TONES | {"key"}) and not in_cell:
                rep.error(tok, "tone_outside_cell")
            elif "key" in span_classes and col != 0:
                rep.error(tok, "key_not_first")


def check_links(tokens: list[Token], rejected: list[str], fallback: Token | None, rep: Report) -> None:
    """Markdown links markdown-it refused. Left alone, they would show up as plain text."""
    for url in dict.fromkeys(rejected):
        raw = unquote(url)
        at = next((t for t in tokens if t.type == "inline" and (raw in t.content or url in t.content)), fallback)
        rep.error(at, "link", url=url)


def check_mermaid(tokens: list[Token], rep: Report) -> None:
    """The template decides colors and shapes. Diagrams only name colors (class name bad / name:::bad)."""
    names = ", ".join(MERMAID_COLORS)
    for tok in tokens:
        if tok.type != "fence" or tok.info.strip() != "mermaid":
            continue
        src = tok.content
        for m in MERMAID_STYLE.finditer(src):
            snippet = m.group(0).strip()[:40]
            rep.error(tok, "mermaid_style", 1 + src.count("\n", 0, m.start()), snippet=snippet, names=names)
        found = list(MERMAID_CLASS_INLINE.finditer(src))
        if MERMAID_WITH_CLASSES.match(src):
            found += MERMAID_CLASS_LINE.finditer(src)
        for m in found:
            if m.group(1) not in MERMAID_COLORS:
                rep.error(tok, "mermaid_color", 1 + src.count("\n", 0, m.start()), name=m.group(1), names=names)


def slug(text: str) -> str:
    return re.sub(r"[^\w\-]+", "-", text.strip().lower()).strip("-") or "section"


def heading_ids(state) -> None:
    """Give headings ids. Badges are left out, so adding or removing one keeps links working."""
    seen: dict[str, int] = {}
    for i, tok in enumerate(state.tokens):
        if tok.type == "heading_open":
            base = slug(plain_text(state.tokens[i + 1].children))
            n = seen.get(base, 0)
            seen[base] = n + 1
            tok.attrSet("id", base if n == 0 else f"{base}-{n}")


Heading = tuple[int, str, str, str | None]  # level, text, id, pin


def take_headings(tokens: list[Token], rep: Report) -> tuple[Token | None, list[Heading]]:
    """Remove the h1 from the body and return it. One h1 at the top; levels never skip."""
    heads = [i for i, tok in enumerate(tokens) if tok.type == "heading_open"]
    h1s = [i for i in heads if tokens[i].tag == "h1"]
    first = next((i for i, tok in enumerate(tokens) if tok.type != "front_matter"), None)
    if len(h1s) != 1:
        rep.error(None, "h1_count", n=len(h1s))
    elif h1s[0] != first:
        rep.error(tokens[h1s[0]], "h1_first")
    headings, prev = [], 1
    for i in heads:
        level = int(tokens[i].tag[1])
        if level > prev + 1:
            rep.error(tokens[i], "heading_skip", a=prev, b=level)
        prev = level
        children = tokens[i + 1].children
        headings.append((level, plain_text(children), str(tokens[i].attrGet("id")), heading_pin(children)))
    if not h1s:
        return None, headings
    title = tokens[h1s[0] + 1]
    del tokens[h1s[0] : h1s[0] + 3]
    return title, headings


def build_toc(headings: list[Heading]) -> str:
    """A table of contents when there are four or more h2. h3 sit under their h2 (shown in the wide layout)."""
    tree: list[tuple[Heading, list[Heading]]] = []
    for h in headings:
        if h[0] == 2:
            tree.append((h, []))
        elif h[0] == 3 and tree:
            tree[-1][1].append(h)
    if len(tree) < 4:
        return ""

    def link(h: Heading) -> str:
        _, text, anchor, pin = h
        if pin and text.startswith(pin):
            rest = html.escape(text[len(pin) :].strip())
            return f'<a href="#{anchor}"><span class="pin">{html.escape(pin)}</span>{rest}</a>'
        return f'<a href="#{anchor}">{html.escape(text)}</a>'

    items = []
    for h, subs in tree:
        sub = "".join(f"<li>{link(s)}</li>" for s in subs)
        items.append(f"<li>{link(h)}{f'<ul>{sub}</ul>' if sub else ''}</li>")
    label = msg("toc")
    return f'<nav class="toc" aria-label="{label}"><p class="toc-title">{label}</p><ul>{"".join(items)}</ul></nav>'


def build_md() -> MarkdownIt:
    md = (
        MarkdownIt("gfm-like", {"tasklists": True})
        .use(front_matter_plugin)
        .use(footnote_plugin)
        .use(attrs_plugin, after=("span_close",), spans=True)
    )
    md.core.ruler.after("block", "callout", callout_rule)
    md.core.ruler.push("heading_ids", heading_ids)

    # Remember the links markdown-it refuses: it would silently print them as text.
    md.rejected_links = []
    default_validate = md.validateLink

    def validate_link(url: str) -> bool:
        if bad_link(url):
            md.rejected_links.append(url)
            return False
        return default_validate(url)

    md.validateLink = validate_link
    default_fence = md.renderer.rules["fence"]

    def fence(_renderer, tokens, idx, options, env):
        tok = tokens[idx]
        if tok.info.strip() == "mermaid":
            return f'<pre class="mermaid">{html.escape(tok.content)}</pre>\n'
        return default_fence(tokens, idx, options, env)

    md.add_render_rule("fence", fence)
    md.add_render_rule("table_open", lambda *a: '<div class="table-wrap"><table>\n')
    md.add_render_rule("table_close", lambda *a: "</table></div>\n")
    return md


def embed_source(text: str) -> str:
    # A JSON string with < written as <: </script> cannot appear inside, and json.loads restores it.
    body = json.dumps(text, ensure_ascii=False).replace("<", "\\u003c")
    return f'<script type="application/json" id="{SOURCE_ID}">{body}</script>'


def extract_source(page: str) -> str | None:
    """The .mdk source embedded in an exported report, or None if there is none."""
    m = SOURCE_TAG.search(page)
    return json.loads(m.group(1)) if m else None


def embed_media(body: str, base: Path, rep: Report) -> str:
    """Replace relative src paths with data: URLs. Paths are relative to where the HTML is written."""

    def inline(m: re.Match) -> str:
        url = m.group(3)
        if LINK_SCHEME.match(url):
            return m.group(0)
        f = base / unquote(html.unescape(url))
        kind = MEDIA_TYPES.get(f.suffix.lower())
        if kind is None or not f.is_file():
            rep.error(None, "embed_type" if kind is None else "embed_missing", url=url)
            return m.group(0)
        return f'{m.group(1)}"data:{kind};base64,{base64.b64encode(f.read_bytes()).decode()}"'

    return MEDIA_SRC.sub(inline, body)


def render_text(text: str, embed_base: Path | None = None) -> tuple[str, Report]:
    """Render .mdk source to a complete HTML page. The page is produced even when there are errors."""
    rep = Report()
    template = pages.asset(TEMPLATE)
    classes = allowed_classes(template)
    md = build_md()
    tokens = md.parse(text, {})
    check_html(tokens, classes, rep)
    check_callouts(tokens, rep)
    check_mermaid(tokens, rep)
    check_spans(tokens, classes, rep)
    title, headings = take_headings(tokens, rep)

    front = next((tok for tok in tokens if tok.type == "front_matter"), None)
    try:
        meta = (yaml.safe_load(front.content) if front else None) or {}
    except yaml.YAMLError:
        meta = None
    if not isinstance(meta, dict):
        rep.error(front, "front_matter")
        meta = {}
    meta_parts = [html.escape(str(meta["date"]))] if meta.get("date") else []
    if meta.get("meta"):
        meta_tokens = md.parseInline(str(meta["meta"]), {})
        check_html(meta_tokens, classes, rep)
        meta_parts.append(md.renderer.render(meta_tokens, md.options, {}))
    check_links(tokens, md.rejected_links, front, rep)

    toc = build_toc(headings)
    body = md.renderer.render(tokens, md.options, {})
    if embed_base is not None:
        body = embed_media(body, embed_base, rep)
    has_mermaid = any(tok.type == "fence" and tok.info.strip() == "mermaid" for tok in tokens)
    slots = {
        "title": html.escape(plain_text(title.children)) if title else "",
        "h1": md.renderer.renderInline(title.children, md.options, {}) if title else "",
        "meta": f'<p class="meta">{" / ".join(meta_parts)}</p>' if meta_parts else "",
        "toc": toc,
        "main_class": "has-toc" if toc else "",
        "body": body,
        "mermaid": pages.asset(MERMAID) if has_mermaid else "",
        "source": embed_source(text),
    }
    rep.errors.sort(key=lambda e: e[0] or 0)
    # One pass, so {{...}} written in the body is left alone.
    return re.sub(r"\{\{(\w+)\}\}", lambda m: slots[m.group(1)], template), rep


def render(path: Path, embed_base: Path | None = None) -> tuple[str, Report]:
    return render_text(path.read_text(encoding="utf-8"), embed_base)
