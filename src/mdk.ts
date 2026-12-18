// mdk ("markdown kura"): Markdown reports with a fixed look, rendered as one self-contained HTML file.
//
// An .mdk file is GitHub-flavored Markdown plus a few extensions:
//
// - YAML front matter with `date` and `meta` (a short line under the title)
// - Obsidian-style callouts: `> [!note] Title`, folded with `[!note]-`
// - attribute spans in tables: `[text]{.bad}` colors a cell, `[A]{.key}` in the first cell bolds the row
// - a fixed set of raw-HTML parts (badges, cards, pins, two columns, hand-drawn SVG, ...)
// - mermaid diagrams that use color names only
//
// Authors never write CSS. The look comes from the template (assets/mdk.html) alone, and the checks below reject
// anything that would change it: style attributes, classes the template does not define, colors and shapes in
// mermaid, links that only work on the author's machine (file://), and so on.
//
// The .mdk source is embedded in the HTML, so an exported report can be turned back into .mdk.
// The writing guide for authors (people and coding agents) is skills/kura/SKILL.md.

import fs from "node:fs";
import path from "node:path";
import { Parser } from "htmlparser2";
import type { Token } from "markdown-it";
import MarkdownIt from "markdown-it";
import footnote from "markdown-it-footnote";
import {
  CALLOUT_GROUP_OF,
  calloutRule,
  frontMatterPlugin,
  type HeadingInfo,
  spanPlugin,
  tableCellLinesPlugin,
  taskListPlugin,
} from "./markdown.ts";
import { asset } from "./pages.ts";
import { loadYaml } from "./scan.ts";
import {
  escapeHtml,
  isMapping,
  oneLine,
  readTextStrict,
  repr,
  strip,
  suffix,
  truthy,
  unescapeHtml,
  unquote,
  W,
} from "./util.ts";

export const TEMPLATE = "mdk.html";
export const MERMAID = "mdk-mermaid.html";

/** The source travels inside the HTML. Reports exported by md-report, kura's predecessor, used the old id. */
const SOURCE_ID = "kura-source";
const SOURCE_TAG = /<script type="application\/json" id="(?:kura-source|md-report-source)">([\s\S]*?)<\/script>/;

/** Raw HTML that authors may use. The allowed classes come from the parts section of the template. */
const ALLOWED_TAGS = new Set([
  ...["div", "span", "p", "br", "b", "strong", "i", "em", "code", "small", "sub", "sup", "kbd", "a", "img"],
  ...["ul", "ol", "li", "details", "summary", "table", "thead", "tbody", "tr", "th", "td", "audio"],
  ...["svg", "g", "rect", "circle", "ellipse", "line", "path", "polyline", "polygon", "text", "tspan", "title"],
]);
/** No attributes that decide the look (style, fill, color, ...). */
const ALLOWED_ATTRS = new Set([
  ...["class", "id", "href", "src", "alt", "title", "rowspan", "colspan", "open", "role", "aria-label"],
  ...["aria-hidden", "controls", "preload"],
  ...["xmlns", "viewbox", "width", "height", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry"],
  ...["d", "points", "transform", "text-anchor"],
]);
const PARTS_RE = /\/\* parts \*\/([\s\S]*?)\/\* \/parts \*\//;

/** Links must work for every reader: http(s), mailto or a relative path. Not file:// and the like. */
const LINK_SCHEMES = new Set(["http", "https", "mailto"]);
const LINK_SCHEME = new RegExp(`^\\s*([a-zA-Z](?:${W}|[+.-])*):`, "u");

/** --embed replaces relative audio and image paths with the file contents (data: URLs). */
const MEDIA_SRC = /(<(?:audio|img|source|video)\b[^>]*?\bsrc=)(["'])([\s\S]*?)\2/g;
const MEDIA_TYPES: Record<string, string> = {
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

/** Mermaid colors are derived from the template's colors (assets/mdk-mermaid.html). Diagrams name them only. */
const MERMAID_COLORS = ["info", "ok", "ask", "warn", "bad", "key"];
const MERMAID_STYLE = new RegExp(
  `^[ \\t]*(?:style|classDef|linkStyle)(?!${W}).*|%%\\{.*|^[ \\t]*rect[ \\t]+rgba?\\(.*`,
  "gmu",
);
const MERMAID_CLASS_LINE = /^[ \t]*class[ \t]+\S+[ \t]+(\S+)[ \t]*$/gm;
const MERMAID_CLASS_INLINE = new RegExp(`:::((?:${W}|-)+)`, "gu");
const MERMAID_WITH_CLASSES = /^\s*(?:flowchart|graph|stateDiagram)/;

const BADGE_OPEN = /^<span\s+class="badge\b/;
const PIN_OPEN = /^<span\s+class="pin\b/;

/** Cell colors ([text]{.bad}) and row emphasis ([A]{.key} in the first cell) only work inside tables. */
const CELL_TONES = new Set(["info", "ok", "ask", "warn", "bad"]);

type Values = Record<string, string | number>;

export const MESSAGES: Record<string, (v: Values) => string> = {
  link: (v) => `Link ${repr(String(v.url))} is not allowed. Use http(s), mailto or a relative path (./other.html)`,
  tag: (v) => `<${v.tag}> is not allowed. The look comes from the template; draw with mermaid or the SVG parts`,
  attr: (v) => `<${v.tag}>: the attribute ${v.name} is not allowed. Use the classes of the parts for the look`,
  class: (v) => `Class ${repr(String(v.cls))} is not a part. Available: ${v.classes}`,
  callout: (v) => `There is no callout type [!${v.kind}]. Available: ${v.kinds}`,
  span_attrs: (v) => `[text]{...} takes classes only (${v.attrs} not allowed)`,
  tone_outside_cell: () => "Colors such as [text]{.bad} and key only work in table cells. Use a badge in text",
  key_not_first: () => "key (row emphasis) goes in the first cell of a row",
  mermaid_style: (v) =>
    `Do not set colors or shapes in mermaid (${v.snippet}). Color a node by name with` +
    ` \`class name bad\` or \`name:::bad\` (flowchart, stateDiagram). Colors: ${v.names}`,
  mermaid_color: (v) => `There is no mermaid color ${repr(String(v.name))}. Colors: ${v.names}`,
  h1_count: (v) => `Write exactly one h1 (# Title); found ${v.n}`,
  h1_first: () => "Put the h1 (# Title) right after the front matter, before any text",
  heading_skip: (v) => `The headings jump from h${v.a} to h${v.b}`,
  front_matter: () => "The front matter (between the --- lines) must be YAML key: value pairs",
  embed_missing: (v) => `--embed: ${v.url} cannot be embedded (file not found)`,
  embed_type: (v) => `--embed: ${v.url} cannot be embedded (unsupported type)`,
  toc: () => "Contents",
  details: () => "Details",
};

export function msg(key: string, values: Values = {}): string {
  return MESSAGES[key](values);
}

/** A problem found while rendering: its line (1-based) or null, and the message. */
export type Problem = [line: number | null, message: string];

/** Problems found while rendering one file. */
export class Report {
  readonly errors: Problem[] = [];

  error(token: Token | null | undefined, key: string, values: Values = {}, offset = 0): void {
    const line = token?.map ? token.map[0] + 1 + offset : null;
    this.errors.push([line, msg(key, values)]);
  }
}

/** The classes defined between /* parts *\/ and /* /parts *\/ in the template. */
export function allowedClasses(template: string): Set<string> {
  const m = PARTS_RE.exec(template);
  const css = (m ? m[1] : "").replace(/\/\*[\s\S]*?\*\//g, "");
  return new Set([...css.matchAll(/\.([a-z][\w-]*)/g)].map((x) => x[1]));
}

export function badLink(url: string | null | undefined): boolean {
  const m = LINK_SCHEME.exec(url ?? "");
  return Boolean(m && !LINK_SCHEMES.has(m[1].toLowerCase()));
}

/** The text of a heading. Badges are left out of the TOC, the id and <title>. */
export function plainText(children: Token[] | null | undefined): string {
  const out: string[] = [];
  let inBadge = false;
  for (const c of children ?? []) {
    if (c.type === "html_inline") {
      if (BADGE_OPEN.test(c.content)) inBadge = true;
      else if (inBadge && c.content.startsWith("</span")) inBadge = false;
    } else if (!inBadge && (c.type === "text" || c.type === "code_inline")) {
      out.push(c.content);
    }
  }
  return oneLine(out.join(""));
}

/** The number of a pin (<span class="pin">2</span>) at the start of a heading. The TOC shows it too. */
function headingPin(children: Token[] | null | undefined): string | null {
  const c = children ?? [];
  if (c.length >= 2 && c[0].type === "html_inline" && PIN_OPEN.test(c[0].content) && c[1].type === "text") {
    return strip(c[1].content);
  }
  return null;
}

/** The start tags and attributes in a piece of raw HTML that are not allowed. Text is not looked at. */
function tagProblems(src: string, classes: Set<string>): [string, Values][] {
  const problems: [string, Values][] = [];
  let attrs: [string, string][] = [];
  const parser = new Parser(
    {
      onopentagname() {
        attrs = [];
      },
      onattribute(name, value) {
        attrs.push([name, value]);
      },
      onopentag(tag) {
        if (!ALLOWED_TAGS.has(tag)) {
          problems.push(["tag", { tag }]);
          return;
        }
        for (const [name, value] of attrs) {
          if ((name === "href" || name === "src") && badLink(value)) problems.push(["link", { url: value }]);
          else if (!ALLOWED_ATTRS.has(name)) problems.push(["attr", { tag, name }]);
          else if (name === "class") {
            for (const cls of value.split(/\s+/).filter(Boolean)) {
              if (!classes.has(cls)) problems.push(["class", { cls, classes: [...classes].sort().join(", ") }]);
            }
          }
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(src); // no end(): a tag cut off at the end is not reported, as before
  return problems;
}

/** Check the raw HTML an author wrote, footnotes included. */
function checkHtml(tokens: Token[], classes: Set<string>, rep: Report): void {
  for (const tok of tokens) {
    const sources =
      tok.type === "html_block"
        ? [tok.content]
        : (tok.children ?? []).filter((c) => c.type === "html_inline").map((c) => c.content);
    for (const src of sources) {
      for (const [key, values] of tagProblems(src, classes)) rep.error(tok, key, values);
    }
  }
}

function checkCallouts(tokens: Token[], rep: Report): void {
  for (const tok of tokens) {
    if (tok.type === "callout_open" && !(tok.meta.kind in CALLOUT_GROUP_OF)) {
      rep.error(tok, "callout", { kind: tok.meta.kind, kinds: Object.keys(CALLOUT_GROUP_OF).sort().join(", ") });
    }
  }
}

/** [text]{.class} spans: classes of the parts only. Colors and key only work in table cells. */
function checkSpans(tokens: Token[], classes: Set<string>, rep: Report): void {
  let col = -1;
  tokens.forEach((tok, i) => {
    if (tok.type === "tr_open") col = -1;
    else if (tok.type === "td_open" || tok.type === "th_open") col += 1;
    if (tok.type !== "inline") return;
    const inCell = i > 0 && (tokens[i - 1].type === "td_open" || tokens[i - 1].type === "th_open");
    for (const c of tok.children ?? []) {
      if (c.type !== "span_open") continue;
      const names = (c.attrs ?? []).map(([k]) => k);
      const extra = [...new Set(names)].filter((k) => k !== "class").sort();
      if (extra.length) rep.error(tok, "span_attrs", { attrs: extra.join(", ") });
      const spanClasses = new Set((c.attrGet("class") ?? "").split(/\s+/).filter(Boolean));
      for (const cls of [...spanClasses].filter((x) => !classes.has(x)).sort()) {
        rep.error(tok, "class", { cls, classes: [...classes].sort().join(", ") });
      }
      if (spanClasses.has("badge") || spanClasses.has("miss")) continue; // these color themselves, not the cell
      const tone = [...spanClasses].some((x) => CELL_TONES.has(x) || x === "key");
      if (tone && !inCell) rep.error(tok, "tone_outside_cell");
      else if (spanClasses.has("key") && col !== 0) rep.error(tok, "key_not_first");
    }
  });
}

/** Markdown links markdown-it refused. Left alone, they would show up as plain text. */
function checkLinks(tokens: Token[], rejected: string[], fallback: Token | undefined, rep: Report): void {
  for (const url of new Set(rejected)) {
    const raw = unquote(url);
    const at = tokens.find((t) => t.type === "inline" && (t.content.includes(raw) || t.content.includes(url)));
    rep.error(at ?? fallback, "link", { url });
  }
}

function lineOf(src: string, index: number): number {
  let n = 1;
  for (let i = src.indexOf("\n"); i >= 0 && i < index; i = src.indexOf("\n", i + 1)) n++;
  return n;
}

/** The template decides colors and shapes. Diagrams only name colors (class name bad / name:::bad). */
function checkMermaid(tokens: Token[], rep: Report): void {
  const names = MERMAID_COLORS.join(", ");
  for (const tok of tokens) {
    if (tok.type !== "fence" || strip(tok.info) !== "mermaid") continue;
    const src = tok.content;
    for (const m of src.matchAll(MERMAID_STYLE)) {
      const snippet = Array.from(strip(m[0])).slice(0, 40).join("");
      rep.error(tok, "mermaid_style", { snippet, names }, lineOf(src, m.index));
    }
    const found = [...src.matchAll(MERMAID_CLASS_INLINE)];
    if (MERMAID_WITH_CLASSES.test(src)) found.push(...src.matchAll(MERMAID_CLASS_LINE));
    for (const m of found) {
      if (!MERMAID_COLORS.includes(m[1])) rep.error(tok, "mermaid_color", { name: m[1], names }, lineOf(src, m.index));
    }
  }
}

const SLUG_JUNK = new RegExp(`(?:(?!${W}|-)[\\s\\S])+`, "gu");

export function slug(text: string): string {
  return (
    strip(text)
      .toLowerCase()
      .replace(SLUG_JUNK, "-")
      .replace(/^-+|-+$/g, "") || "section"
  );
}

/** Give headings ids. Badges are left out, so adding or removing one keeps links working. */
function headingIds(state: { tokens: Token[] }): void {
  const seen = new Map<string, number>();
  state.tokens.forEach((tok, i) => {
    if (tok.type !== "heading_open") return;
    const base = slug(plainText(state.tokens[i + 1].children));
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    tok.attrSet("id", n === 0 ? base : `${base}-${n}`);
  });
}

/** level, text, id, pin */
type Heading = [level: number, text: string, id: string, pin: string | null];

/** Remove the h1 from the body and return it. One h1 at the top; levels never skip. */
function takeHeadings(tokens: Token[], rep: Report): [Token | null, Heading[]] {
  const heads = tokens.flatMap((tok, i) => (tok.type === "heading_open" ? [i] : []));
  const h1s = heads.filter((i) => tokens[i].tag === "h1");
  const first = tokens.findIndex((tok) => tok.type !== "front_matter");
  if (h1s.length !== 1) rep.error(null, "h1_count", { n: h1s.length });
  else if (h1s[0] !== first) rep.error(tokens[h1s[0]], "h1_first");
  const headings: Heading[] = [];
  let prev = 1;
  for (const i of heads) {
    const level = Number(tokens[i].tag[1]);
    if (level > prev + 1) rep.error(tokens[i], "heading_skip", { a: prev, b: level });
    prev = level;
    const children = tokens[i + 1].children;
    headings.push([level, plainText(children), String(tokens[i].attrGet("id")), headingPin(children)]);
  }
  if (!h1s.length) return [null, headings];
  const title = tokens[h1s[0] + 1];
  tokens.splice(h1s[0], 3);
  return [title, headings];
}

/** A table of contents when there are four or more h2. h3 sit under their h2 (shown in the wide layout). */
function buildToc(headings: Heading[]): string {
  const tree: [Heading, Heading[]][] = [];
  for (const h of headings) {
    if (h[0] === 2) tree.push([h, []]);
    else if (h[0] === 3 && tree.length) tree[tree.length - 1][1].push(h);
  }
  if (tree.length < 4) return "";
  const link = ([, text, anchor, pin]: Heading) => {
    if (pin && text.startsWith(pin)) {
      const rest = escapeHtml(strip(text.slice(pin.length)));
      return `<a href="#${anchor}"><span class="pin">${escapeHtml(pin)}</span>${rest}</a>`;
    }
    return `<a href="#${anchor}">${escapeHtml(text)}</a>`;
  };
  const items = tree.map(([h, subs]) => {
    const sub = subs.map((s) => `<li>${link(s)}</li>`).join("");
    return `<li>${link(h)}${sub ? `<ul>${sub}</ul>` : ""}</li>`;
  });
  const label = msg("toc");
  return `<nav class="toc" aria-label="${label}"><p class="toc-title">${label}</p><ul>${items.join("")}</ul></nav>`;
}

/** A markdown-it for .mdk, and the links it refused while parsing. */
function buildMd(): { md: MarkdownIt; rejected: string[] } {
  const md = new MarkdownIt("commonmark", { html: true, linkify: true })
    .enable(["table", "strikethrough", "linkify"])
    .use(frontMatterPlugin)
    .use(footnote)
    .use(spanPlugin)
    .use(taskListPlugin)
    .use(tableCellLinesPlugin);
  md.core.ruler.after("block", "callout", calloutRule);
  md.core.ruler.push("heading_ids", headingIds);

  // Remember the links markdown-it refuses: it would silently print them as text.
  const rejected: string[] = [];
  const defaultValidate = md.validateLink.bind(md);
  md.validateLink = (url: string) => {
    if (badLink(url)) {
      rejected.push(url);
      return false;
    }
    return defaultValidate(url);
  };
  const defaultFence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const tok = tokens[idx];
    if (strip(tok.info) === "mermaid") return `<pre class="mermaid">${escapeHtml(tok.content)}</pre>\n`;
    return defaultFence ? defaultFence(tokens, idx, options, env, self) : "";
  };
  md.renderer.rules.table_open = () => '<div class="table-wrap"><table>\n';
  md.renderer.rules.table_close = () => "</table></div>\n";
  return { md, rejected };
}

let headingMd: MarkdownIt | undefined;

/** The headings of an .mdk report, with the ids the rendered page gives them. */
export function reportHeadings(text: string): HeadingInfo[] {
  headingMd ??= buildMd().md;
  const tokens = headingMd.parse(text, {});
  return tokens.flatMap((tok, i) =>
    tok.type === "heading_open" && tok.map
      ? [
          {
            level: Number(tok.tag[1]),
            text: plainText(tokens[i + 1].children),
            id: String(tok.attrGet("id") ?? ""),
            line: tok.map[0],
          },
        ]
      : [],
  );
}

function embedSource(text: string): string {
  // A JSON string with < written as \u003c: </script> cannot appear inside, and JSON.parse restores it.
  const body = JSON.stringify(text).replaceAll("<", "\\u003c");
  return `<script type="application/json" id="${SOURCE_ID}">${body}</script>`;
}

/** The .mdk source embedded in an exported report, or null if there is none. */
export function extractSource(page: string): string | null {
  const m = SOURCE_TAG.exec(page);
  return m ? JSON.parse(m[1]) : null;
}

/** Replace relative src paths with data: URLs. Paths are relative to where the HTML is written. */
function embedMedia(body: string, base: string, rep: Report): string {
  return body.replace(MEDIA_SRC, (whole, head: string, _q: string, url: string) => {
    if (LINK_SCHEME.test(url)) return whole;
    const f = path.resolve(base, unquote(unescapeHtml(url)));
    const kind = MEDIA_TYPES[suffix(f).toLowerCase()];
    let isFile = false;
    try {
      isFile = fs.statSync(f).isFile();
    } catch {}
    if (kind === undefined || !isFile) {
      rep.error(null, kind === undefined ? "embed_type" : "embed_missing", { url });
      return whole;
    }
    return `${head}"data:${kind};base64,${fs.readFileSync(f).toString("base64")}"`;
  });
}

/** Render .mdk source to a complete HTML page. The page is produced even when there are errors. */
export function renderText(text: string, embedBase: string | null = null): [string, Report] {
  const rep = new Report();
  const template = asset(TEMPLATE);
  const classes = allowedClasses(template);
  const { md, rejected } = buildMd();
  const tokens = md.parse(text, {});
  checkHtml(tokens, classes, rep);
  checkCallouts(tokens, rep);
  checkMermaid(tokens, rep);
  checkSpans(tokens, classes, rep);
  const [title, headings] = takeHeadings(tokens, rep);

  const front = tokens.find((tok) => tok.type === "front_matter");
  let meta: unknown;
  try {
    meta = front ? loadYaml(front.content) : null;
    if (!truthy(meta)) meta = {};
  } catch {
    meta = null;
  }
  if (!isMapping(meta)) {
    rep.error(front, "front_matter");
    meta = {};
  }
  const fields = meta as Record<string, unknown>;
  const metaParts = truthy(fields.date) ? [escapeHtml(String(fields.date))] : [];
  if (truthy(fields.meta)) {
    const metaTokens = md.parseInline(String(fields.meta), {});
    checkHtml(metaTokens, classes, rep);
    metaParts.push(md.renderer.render(metaTokens, md.options, {}));
  }
  checkLinks(tokens, rejected, front, rep);

  const toc = buildToc(headings);
  let body = md.renderer.render(tokens, md.options, {});
  if (embedBase !== null) body = embedMedia(body, embedBase, rep);
  const hasMermaid = tokens.some((tok) => tok.type === "fence" && strip(tok.info) === "mermaid");
  const slots: Record<string, string> = {
    title: title ? escapeHtml(plainText(title.children)) : "",
    h1: title ? md.renderer.renderInline(title.children ?? [], md.options, {}) : "",
    meta: metaParts.length ? `<p class="meta">${metaParts.join(" / ")}</p>` : "",
    toc,
    main_class: toc ? "has-toc" : "",
    body,
    mermaid: hasMermaid ? asset(MERMAID) : "",
    source: embedSource(text),
  };
  rep.errors.sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
  // One pass, so {{...}} written in the body is left alone.
  return [template.replace(/\{\{(\w+)\}\}/g, (m, name: string) => slots[name] ?? m), rep];
}

export function render(file: string, embedBase: string | null = null): [string, Report] {
  return renderText(readTextStrict(file), embedBase);
}
