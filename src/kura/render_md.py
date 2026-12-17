"""Render a Markdown note (.md, e.g. from an Obsidian vault) as an HTML page.

Front matter becomes badges under the title, and [[wikilinks]] are looked up by file name within
the same root, as in Obsidian. Mermaid and syntax highlighting load from a CDN, only on pages that use them.
"""

import html
import re
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

from markdown_it import MarkdownIt
from mdit_py_plugins.anchors import anchors_plugin
from mdit_py_plugins.footnote import footnote_plugin
from mdit_py_plugins.tasklists import tasklists_plugin

from . import index, pages, urls
from .config import Config, Root
from .index import as_list, as_str
from .mdk import callout_rule
from .text import t

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"}

CDN_HIGHLIGHT = (
    '<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.11.1/build/styles/github.min.css"'
    ' media="(prefers-color-scheme: light)">'
    '<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.11.1/build/styles/github-dark.min.css"'
    ' media="(prefers-color-scheme: dark)">'
    '<script src="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.11.1/build/highlight.min.js"></script>'
    "<script>hljs.highlightAll()</script>"
)
CDN_MERMAID = (
    '<script type="module">'
    'import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";'
    'mermaid.initialize({startOnLoad: false, securityLevel: "loose",'
    ' theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "default"});'
    'await mermaid.run({querySelector: "pre.mermaid"});'
    "</script>"
)


def slugify(s: str) -> str:
    s = re.sub(r"[^\w\- ]", "", s.strip().lower())
    return re.sub(r"\s+", "-", s)


def note_lookup(root: Root) -> dict[str, str]:
    """File name (and stem, for notes) → path in the root. Like Obsidian, folders do not matter."""

    def build(files: list[tuple[Path, str]]) -> dict[str, str]:
        table: dict[str, str] = {}
        for p, rel in files:
            table.setdefault(p.name, rel)
            if p.suffix.lower() in index.NOTE_EXTS:
                table.setdefault(p.stem, rel)
        return table

    return index.derived(root, "note_lookup", build)


def wikilink_rule(state, silent: bool) -> bool:
    """markdown-it inline rule for [[name]], [[name|alias]], [[name#heading]] and ![[image.png]]."""
    src, pos = state.src, state.pos
    embed = src.startswith("![[", pos)
    if not (embed or src.startswith("[[", pos)):
        return False
    start = pos + (3 if embed else 2)
    end = src.find("]]", start)
    if end < 0 or "\n" in src[start:end] or end == start:
        return False
    if not silent:
        root: Root = state.env["root"]
        target, _, alias = src[start:end].partition("|")
        name, _, heading = target.partition("#")
        name = name.strip()
        rel = state.env["lookup"].get(name) if name else None
        href = (root.url(rel) if rel else "") + (f"#{slugify(heading)}" if heading else "")
        label = alias.strip() or (target.strip() if name else heading.strip())
        if embed and rel and Path(rel).suffix.lower() in IMAGE_EXTS:
            tok = state.push("html_inline", "", 0)
            tok.content = f'<img src="{html.escape(root.url(rel))}" alt="{html.escape(label)}">'
        else:
            tok = state.push("link_open", "a", 1)
            tok.attrSet("href", href or "#")
            tok.attrSet("class", "wikilink" if (rel or not name) else "wikilink missing")
            if not rel and name:
                tok.attrSet("title", t("note_missing"))
            tok = state.push("text", "", 0)
            tok.content = label
            state.push("link_close", "a", -1)
    state.pos = end + 2
    return True


def make_md() -> MarkdownIt:
    md = (
        MarkdownIt("commonmark", {"html": True, "linkify": True})
        .enable(["table", "strikethrough", "linkify"])
        .use(footnote_plugin)
        .use(tasklists_plugin)
        .use(anchors_plugin, min_level=1, max_level=4, slug_func=slugify)
    )
    md.inline.ruler.before("link", "wikilink", wikilink_rule)
    md.core.ruler.after("block", "callout", callout_rule)  # > [!note] Title, as in Obsidian and .mdk
    # markdown-it drops file: links by default. Notes use file:// for local files, so let them
    # through; render_markdown() rewrites them to kura URLs.
    md.validateLink = lambda url: not re.match(r"(?i)\s*(javascript|vbscript|data):", url)
    default_fence = md.renderer.rules["fence"]

    def fence(self, tokens, idx, options, env):
        info = tokens[idx].info.strip().split()
        if info and info[0] == "mermaid":
            env["has_mermaid"] = True
            return f'<pre class="mermaid">{html.escape(tokens[idx].content)}</pre>\n'
        env["has_code"] = True
        return default_fence(tokens, idx, options, env)

    md.add_render_rule("fence", fence)
    return md


MD = make_md()


def render_markdown(text: str, root: Root, cfg: Config) -> tuple[str, list[tuple[int, str, str]], dict]:
    """Return (HTML, table of contents as (level, anchor, text), render env)."""
    env = {"lookup": note_lookup(root), "root": root}
    tokens = MD.parse(text, env)
    toc = []
    for i, tok in enumerate(tokens):
        if tok.type == "heading_open" and tok.tag in ("h2", "h3"):
            toc.append((int(tok.tag[1]), str(tok.attrGet("id") or ""), tokens[i + 1].content))
        for c in tok.children or []:
            href = str(c.attrGet("href") or "") if c.type == "link_open" else ""
            if href.startswith("file://"):
                # Browsers refuse to open file:// from an http page, so point the link at kura instead.
                url = urlsplit(href)
                fragment = f"#{url.fragment}" if url.fragment else ""
                local = index.local_url(cfg, Path(unquote(url.path)))
                if local is None:  # a static build has no /_kura/local, and must not publish local paths
                    c.attrs.pop("href", None)
                    continue
                c.attrSet("href", local + fragment)
                if not urls.site().static:
                    c.attrSet("title", unquote(url.path))
    return MD.renderer.render(tokens, MD.options, env), toc, env


def props_html(meta: dict, root: Root) -> str:
    """Front matter as badges (type, tags), dates, sources and any other keys.

    The badges link to the index of the root, filtered by that value.
    """
    base = root.url()
    out = []
    if as_str(meta.get("type")):
        kind = as_str(meta["type"])
        out.append(
            f'<a class="badge type-{html.escape(kind)}" href="{base}?type={quote(kind)}">{html.escape(kind)}</a>'
        )
    for tag in as_list(meta.get("tags")):
        out.append(f'<a class="chip" href="{base}?tag={quote(tag)}">#{html.escape(tag)}</a>')
    dates = [f"{t(k)} {html.escape(as_str(meta[k]))}" for k in ("created", "updated") if as_str(meta.get(k))]
    if dates:
        out.append(f'<span class="dates">{" · ".join(dates)}</span>')
    extra = ""
    sources = as_list(meta.get("source"))
    if sources:
        items = "".join(
            f'<li><a href="{html.escape(s)}" target="_blank" rel="noopener">{html.escape(s)}</a></li>' for s in sources
        )
        summary = t("sources", n=len(sources))
        extra += f'<details class="sources"><summary>{summary}</summary><ul>{items}</ul></details>'
    known = {"type", "tags", "created", "updated", "source"}
    rest = [(k, v) for k, v in meta.items() if k not in known and as_list(v)]
    if rest:
        rows = "".join(f"<dt>{html.escape(str(k))}</dt><dd>{html.escape(', '.join(as_list(v)))}</dd>" for k, v in rest)
        extra += f'<dl class="extra">{rows}</dl>'
    if not out and not extra:
        return ""
    return f'<div class="props"><div class="chips">{"".join(out)}</div>{extra}</div>'


def page(p: Path, rel: str, root: Root, cfg: Config, linkers: dict[str, list[str]] | None = None) -> str:
    """A note as a page. linkers: index.linkers(root), passed by callers that render many notes."""
    meta, body = index.split_front_matter(index.read_text(p))
    rendered, toc, env = render_markdown(body, root, cfg)
    props = props_html(meta, root)
    if "</h1>" in rendered:
        rendered = rendered.replace("</h1>", "</h1>" + props, 1)
    else:
        rendered = f"<h1>{html.escape(p.stem)}</h1>{props}{rendered}"

    toc_html = ""
    if len(toc) >= 2:
        items = "".join(
            f'<li class="lv{level}"><a href="#{html.escape(anchor)}">{html.escape(label)}</a></li>'
            for level, anchor, label in toc
        )
        toc_html = f'<nav class="toc"><div class="toc-title">{t("toc")}</div><ul>{items}</ul></nav>'

    back_html = ""
    links = index.backlinks(root, rel, linkers)
    if links:
        items = "".join(f'<li><a href="{root.url(r)}">{html.escape(Path(r).stem)}</a></li>' for r in links)
        back_html = f'<section class="backlinks"><h2>{t("backlinks")}</h2><ul>{items}</ul></section>'

    scripts = (CDN_HIGHLIGHT if env.get("has_code") else "") + (CDN_MERMAID if env.get("has_mermaid") else "")
    return pages.fill(
        pages.asset("doc.html"),
        BASE=urls.url(),
        RAW=urls.raw_url(f"{root.name}/{rel}"),
        TITLE=html.escape(p.stem),
        CRUMB=pages.crumbs(root, rel.rpartition("/")[0]),
        SEARCH=t("search_link"),
        SOURCE=t("source"),
        BODY=rendered,
        TOC=toc_html,
        BACKLINKS=back_html,
        SCRIPTS=scripts,
    )
