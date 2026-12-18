// Render a Markdown note (.md, e.g. from an Obsidian vault) as an HTML page.
//
// Front matter becomes badges under the title, and [[wikilinks]] are looked up by file name within the same root,
// as in Obsidian. Mermaid and syntax highlighting load from a CDN, only on pages that use them.

import type { StateInline, Token } from "markdown-it";
import MarkdownIt from "markdown-it";
import footnote from "markdown-it-footnote";
import type { Config, FileEntry, Root } from "./config.ts";
import { anchorsPlugin, calloutRule, type HeadingInfo, noteTaskListPlugin } from "./markdown.ts";
import { asset, crumbs, fill } from "./pages.ts";
import { asList, asStr, backlinks, derived, localUrl, splitFrontMatter } from "./scan.ts";
import { t } from "./text.ts";
import * as urls from "./urls.ts";
import { escapeHtml, oneLine, quote, readText, stem, strip, suffix, unquote, W, WS } from "./util.ts";

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"]);

const CDN_HIGHLIGHT =
  '<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.11.1/build/styles/github.min.css"' +
  ' media="(prefers-color-scheme: light)">' +
  '<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.11.1/build/styles/github-dark.min.css"' +
  ' media="(prefers-color-scheme: dark)">' +
  '<script src="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.11.1/build/highlight.min.js"></script>' +
  "<script>hljs.highlightAll()</script>";
const CDN_MERMAID =
  '<script type="module">' +
  'import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";' +
  'mermaid.initialize({startOnLoad: false, securityLevel: "loose",' +
  ' theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "default"});' +
  'await mermaid.run({querySelector: "pre.mermaid"});' +
  "</script>";

const SLUG_DROP = new RegExp(`(?:(?!${W}|[- ])[\\s\\S])`, "gu");
const SLUG_SPACE = new RegExp(`${WS}+`, "gu");

export function slugify(s: string): string {
  return strip(s).toLowerCase().replace(SLUG_DROP, "").replace(SLUG_SPACE, "-");
}

/** File name (and stem, for notes) → path in the root. Like Obsidian, folders do not matter. */
function noteLookup(root: Root): Map<string, string> {
  return derived(root, "note_lookup", (files: FileEntry[]) => {
    const table = new Map<string, string>();
    for (const [p, rel] of files) {
      const name = rel.slice(rel.lastIndexOf("/") + 1);
      if (!table.has(name)) table.set(name, rel);
      if (urls.isNote(p) && suffix(p) && !table.has(stem(p))) table.set(stem(p), rel);
    }
    return table;
  });
}

interface NoteEnv {
  root: Root;
  lookup: Map<string, string>;
  hasMermaid?: boolean;
  hasCode?: boolean;
}

function partition(s: string, sep: string): [string, string] {
  const i = s.indexOf(sep);
  return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + sep.length)];
}

/** markdown-it inline rule for [[name]], [[name|alias]], [[name#heading]] and ![[image.png]]. */
function wikilinkRule(state: StateInline, silent: boolean): boolean {
  const src = state.src;
  const pos = state.pos;
  const embed = src.startsWith("![[", pos);
  if (!embed && !src.startsWith("[[", pos)) return false;
  const start = pos + (embed ? 3 : 2);
  const end = src.indexOf("]]", start);
  if (end < 0 || src.slice(start, end).includes("\n") || end === start) return false;
  if (!silent) {
    const env = state.env as NoteEnv;
    const [target, alias] = partition(src.slice(start, end), "|");
    const [rawName, heading] = partition(target, "#");
    const name = strip(rawName);
    const rel = name ? env.lookup.get(name) : undefined;
    const href = (rel ? env.root.url(rel) : "") + (heading ? `#${slugify(heading)}` : "");
    const label = strip(alias) || (name ? strip(target) : strip(heading));
    if (embed && rel && IMAGE_EXTS.has(suffix(rel).toLowerCase())) {
      const tok = state.push("html_inline", "", 0);
      tok.content = `<img src="${escapeHtml(env.root.url(rel))}" alt="${escapeHtml(label)}">`;
    } else {
      const open = state.push("link_open", "a", 1);
      open.attrSet("href", href || "#");
      open.attrSet("class", rel || !name ? "wikilink" : "wikilink missing");
      if (!rel && name) open.attrSet("title", t("note_missing"));
      const text = state.push("text", "", 0);
      text.content = label;
      state.push("link_close", "a", -1);
    }
  }
  state.pos = end + 2;
  return true;
}

function makeMd(): MarkdownIt {
  const md = new MarkdownIt("commonmark", { html: true, linkify: true })
    .enable(["table", "strikethrough", "linkify"])
    .use(footnote)
    .use(noteTaskListPlugin)
    .use(anchorsPlugin, slugify);
  md.inline.ruler.before("link", "wikilink", wikilinkRule);
  md.core.ruler.after("block", "callout", calloutRule); // > [!note] Title, as in Obsidian and .mdk
  // markdown-it drops file: links by default. Notes use file:// for local files, so let them through;
  // renderMarkdown() rewrites them to kura URLs.
  md.validateLink = (url: string) => !/^\s*(javascript|vbscript|data):/i.test(url);
  const defaultFence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, idx, options, env: NoteEnv, self) => {
    const info = strip(tokens[idx].info).split(/\s+/).filter(Boolean);
    if (info[0] === "mermaid") {
      env.hasMermaid = true;
      return `<pre class="mermaid">${escapeHtml(tokens[idx].content)}</pre>\n`;
    }
    env.hasCode = true;
    return defaultFence ? defaultFence(tokens, idx, options, env, self) : "";
  };
  return md;
}

const MD = makeMd();

/** A local path as Python's Path() writes it: no repeated or trailing slashes, no "." parts. */
function purePath(p: string): string {
  const abs = p.startsWith("/");
  const parts = p.split("/").filter((x) => x && x !== ".");
  return (abs ? "/" : "") + parts.join("/") || (abs ? "/" : ".");
}

type TocEntry = [level: number, anchor: string, text: string];

/** Return [HTML, table of contents as (level, anchor, text), render env]. */
export function renderMarkdown(text: string, root: Root, cfg: Config): [string, TocEntry[], NoteEnv] {
  const env: NoteEnv = { lookup: noteLookup(root), root };
  const tokens = MD.parse(text, env);
  const toc: TocEntry[] = [];
  tokens.forEach((tok: Token, i: number) => {
    if (tok.type === "heading_open" && (tok.tag === "h2" || tok.tag === "h3")) {
      toc.push([Number(tok.tag[1]), String(tok.attrGet("id") ?? ""), tokens[i + 1].content]);
    }
    for (const c of tok.children ?? []) {
      const href = c.type === "link_open" ? String(c.attrGet("href") ?? "") : "";
      if (!href.startsWith("file://")) continue;
      // Browsers refuse to open file:// from an http page, so point the link at kura instead.
      const m = /^file:\/\/[^/?#]*([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/s.exec(href);
      const filePath = unquote(m ? m[1] : "");
      const fragment = m?.[2] ? `#${m[2]}` : "";
      const local = localUrl(cfg, purePath(filePath));
      if (local === null) {
        // a static build has no /_kura/local, and must not publish local paths
        c.attrs = (c.attrs ?? []).filter(([k]) => k !== "href");
        continue;
      }
      c.attrSet("href", local + fragment);
      if (!urls.site().static) c.attrSet("title", filePath);
    }
  });
  return [MD.renderer.render(tokens, MD.options, env), toc, env];
}

/** The headings of a note, with the ids the rendered page gives them. Lines count from the top of the file. */
export function noteHeadings(text: string): HeadingInfo[] {
  const body = splitFrontMatter(text)[1];
  const offset = text.slice(0, text.length - body.length).split("\n").length - 1;
  // Links are not resolved here: only the text of the headings is needed.
  const env = { lookup: new Map<string, string>(), root: null } as unknown as NoteEnv;
  const tokens = MD.parse(body, env);
  return tokens.flatMap((tok, i) =>
    tok.type === "heading_open" && tok.map
      ? [
          {
            level: Number(tok.tag[1]),
            text: oneLine(
              (tokens[i + 1].children ?? [])
                .filter((c) => c.type === "text" || c.type === "code_inline")
                .map((c) => c.content)
                .join(""),
            ),
            id: String(tok.attrGet("id") ?? ""),
            line: tok.map[0] + offset,
          },
        ]
      : [],
  );
}

/**
 * Front matter as badges (type, tags), dates, sources and any other keys.
 *
 * The badges link to the index of the root, filtered by that value.
 */
function propsHtml(meta: Record<string, unknown>, root: Root): string {
  const base = root.url();
  const out: string[] = [];
  const kind = asStr(meta.type);
  if (kind)
    out.push(`<a class="badge type-${escapeHtml(kind)}" href="${base}?type=${quote(kind)}">${escapeHtml(kind)}</a>`);
  for (const tag of asList(meta.tags))
    out.push(`<a class="chip" href="${base}?tag=${quote(tag)}">#${escapeHtml(tag)}</a>`);
  const dates = ["created", "updated"]
    .filter((k) => asStr(meta[k]))
    .map((k) => `${t(k)} ${escapeHtml(asStr(meta[k]))}`);
  if (dates.length) out.push(`<span class="dates">${dates.join(" · ")}</span>`);
  let extra = "";
  const sources = asList(meta.source);
  if (sources.length) {
    const items = sources
      .map((s) => `<li><a href="${escapeHtml(s)}" target="_blank" rel="noopener">${escapeHtml(s)}</a></li>`)
      .join("");
    extra += `<details class="sources"><summary>${t("sources", { n: sources.length })}</summary><ul>${items}</ul></details>`;
  }
  const known = new Set(["type", "tags", "created", "updated", "source"]);
  const rest = Object.entries(meta).filter(([k, v]) => !known.has(k) && asList(v).length);
  if (rest.length) {
    const rows = rest.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(asList(v).join(", "))}</dd>`).join("");
    extra += `<dl class="extra">${rows}</dl>`;
  }
  if (!out.length && !extra) return "";
  return `<div class="props"><div class="chips">${out.join("")}</div>${extra}</div>`;
}

/** A note as a page. byName: linkers(root), passed by callers that render many notes. */
export function page(file: string, rel: string, root: Root, cfg: Config, byName?: Map<string, string[]>): string {
  const [meta, body] = splitFrontMatter(readText(file));
  let [rendered, toc, env] = renderMarkdown(body, root, cfg);
  const props = propsHtml(meta, root);
  if (rendered.includes("</h1>")) rendered = rendered.replace("</h1>", () => `</h1>${props}`);
  else rendered = `<h1>${escapeHtml(stem(file))}</h1>${props}${rendered}`;

  let tocHtml = "";
  if (toc.length >= 2) {
    const items = toc
      .map(
        ([level, anchor, label]) =>
          `<li class="lv${level}"><a href="#${escapeHtml(anchor)}">${escapeHtml(label)}</a></li>`,
      )
      .join("");
    tocHtml = `<nav class="toc"><div class="toc-title">${t("toc")}</div><ul>${items}</ul></nav>`;
  }

  let backHtml = "";
  const links = backlinks(root, rel, byName);
  if (links.length) {
    const items = links.map((r) => `<li><a href="${root.url(r)}">${escapeHtml(stem(r))}</a></li>`).join("");
    backHtml = `<section class="backlinks"><h2>${t("backlinks")}</h2><ul>${items}</ul></section>`;
  }

  const scripts = (env.hasCode ? CDN_HIGHLIGHT : "") + (env.hasMermaid ? CDN_MERMAID : "");
  const cut = rel.lastIndexOf("/");
  return fill(asset("doc.html"), {
    BASE: urls.url(),
    RAW: urls.rawUrl(`${root.name}/${rel}`),
    TITLE: escapeHtml(stem(file)),
    CRUMB: crumbs(root, cut < 0 ? "" : rel.slice(0, cut)),
    SEARCH: t("search_link"),
    SOURCE: t("source"),
    BODY: rendered,
    TOC: tocHtml,
    BACKLINKS: backHtml,
    SCRIPTS: scripts,
  });
}
