// Pages split into sections at their h1 to h3 headings: what `kura search` looks through and `kura show` prints.
//
// A section runs from its heading to the line before the next h1 to h3, so `path:start-end` can be read with any
// tool that reads lines. .md and .mdk headings come from the same markdown-it as the rendered page, so the ids match
// the page's anchors. HTML is read with htmlparser2; its lines are those of the file.

import { Parser } from "htmlparser2";
import { reportHeadings } from "./mdk.ts";
import { noteHeadings } from "./render-md.ts";
import { markdownText, type PageInfo, pageInfo, pageKind } from "./scan.ts";
import { oneLine, readText } from "./util.ts";

export interface Section {
  /** 0 for the text before the first heading, else the level of the heading that starts it (1 to 3). */
  level: number;
  /** The headings above it and its own, the page title left out: ["2. Results", "Latency"]. */
  heading: string[];
  /** The id of its heading in the page ("" if it has none). */
  id: string;
  /** The first and last line, counted from 1. */
  start: number;
  end: number;
  /** Its text on one line, without markup. */
  text: string;
}

export interface PageSections extends PageInfo {
  sections: Section[];
}

/** For HTML, the text of each section with its line breaks, as `kura show` prints it. */
export interface HtmlSection extends Section {
  pretty: string;
}

/** The deepest heading that starts a section. h4 and below stay inside the section above them. */
const MAX_LEVEL = 3;

interface Mark {
  level: number;
  text: string;
  id: string;
  /** From 0. */
  line: number;
}

/** Heading paths for marks, with the page title left out where the first heading repeats it. */
function headingPaths(marks: Mark[], title: string): string[][] {
  const stack: string[] = [];
  // HTML pages often say the same in <title> and <h1>, one a little longer than the other
  const short = oneLine(title).toLowerCase();
  const same = (h: string) => {
    const n = oneLine(h).toLowerCase();
    return Boolean(n && short) && (n.includes(short) || short.includes(n));
  };
  return marks.map((m) => {
    if (m.level === 0) return [];
    stack.length = Math.min(stack.length, m.level - 1);
    while (stack.length < m.level - 1) stack.push("");
    stack.push(m.text);
    const found = stack.filter(Boolean);
    return found.length && same(found[0]) ? found.slice(1) : found;
  });
}

function lineCount(text: string): number {
  if (!text) return 0;
  const n = text.split("\n").length;
  return text.endsWith("\n") ? n - 1 : n;
}

/** Split Markdown at its headings. The heading line itself is left out of the text: it is in heading. */
function markdownSections(raw: string, report: boolean, title: string): Section[] {
  const heads = (report ? reportHeadings(raw) : noteHeadings(raw)).filter((h) => h.level <= MAX_LEVEL);
  const marks: Mark[] = [{ level: 0, text: "", id: "", line: 0 }, ...heads];
  const all = raw.split("\n");
  const total = lineCount(raw);
  const paths = headingPaths(marks, title);
  const out: Section[] = [];
  marks.forEach((m, i) => {
    const next = i + 1 < marks.length ? marks[i + 1].line : total;
    if (next <= m.line) return; // a heading on the first line: nothing before it
    const body = all.slice(m.level ? m.line + 1 : 0, next).join("\n");
    const text = markdownText(body, report);
    if (m.level === 0 && !text) return; // only front matter
    // A report's h1 is its title, at the top of the page: the page shows it without an id
    const id = report && m.level === 1 ? "" : m.id;
    out.push({ level: m.level, heading: paths[i], id, start: m.line + 1, end: Math.max(next, m.line + 1), text });
  });
  return out;
}

const SKIP_TAGS = new Set(["script", "style", "noscript", "template", "head", "title"]);
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "caption",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "thead",
  "tfoot",
  "tr",
  "ul",
]);

/** Text with line breaks: each line on one line of its own, empty lines dropped. */
function prettyText(s: string): string {
  return s.split("\n").map(oneLine).filter(Boolean).join("\n");
}

/** Split HTML at its h1 to h3. Text inside script, style and head is left out. */
export function htmlSections(raw: string, title: string): HtmlSection[] {
  const starts = [0];
  for (let i = raw.indexOf("\n"); i >= 0; i = raw.indexOf("\n", i + 1)) starts.push(i + 1);
  const lineAt = (index: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo; // from 0
  };

  const marks: Mark[] = [{ level: 0, text: "", id: "", line: 0 }];
  const bodies: string[] = [""];
  let skip = 0;
  let pre = 0;
  let heading: { level: number; id: string; line: number; text: string } | null = null;
  const add = (s: string) => {
    if (heading) heading.text += s;
    else bodies[bodies.length - 1] += s;
  };
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (SKIP_TAGS.has(name)) skip += 1;
        if (skip) return;
        if (name === "pre") pre += 1;
        const level = /^h([1-6])$/.exec(name);
        if (level && Number(level[1]) <= MAX_LEVEL && !heading) {
          heading = { level: Number(level[1]), id: attrs.id ?? "", line: lineAt(parser.startIndex), text: "" };
        } else if (BLOCK_TAGS.has(name)) {
          add("\n");
        } else if (name === "td" || name === "th") {
          add(" | ");
        }
      },
      onclosetag(name, implied) {
        if (SKIP_TAGS.has(name)) {
          skip = Math.max(0, skip - 1);
          return;
        }
        if (skip) return;
        if (name === "pre") pre = Math.max(0, pre - 1);
        const h = heading as { level: number; id: string; line: number; text: string } | null;
        if (h && name === `h${h.level}`) {
          marks.push({ level: h.level, text: oneLine(h.text), id: h.id, line: h.line });
          bodies.push("");
          heading = null;
        } else if (BLOCK_TAGS.has(name) && !implied) {
          add("\n");
        }
      },
      ontext(text) {
        // line breaks in the source are spaces, except in <pre>
        if (!skip) add(pre ? text : text.replace(/[\t\n\r\f ]+/g, " "));
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(raw);
  parser.end();

  const total = lineCount(raw);
  const paths = headingPaths(marks, title);
  const out: HtmlSection[] = [];
  marks.forEach((m, i) => {
    const pretty = prettyText(bodies[i]);
    const text = oneLine(pretty.replace(/(^|\s)\|(?=\s|$)/g, " ")); // without the table cell marks
    if (m.level === 0 && !text) return;
    const next = i + 1 < marks.length ? marks[i + 1].line : total;
    // Two headings can share a line in HTML: such a section ends on the line it starts.
    out.push({
      level: m.level,
      heading: paths[i],
      id: m.id,
      start: m.line + 1,
      end: Math.max(next, m.line + 1),
      text,
      pretty,
    });
  });
  return out;
}

/** The sections of an .md, .mdk or .html file, with what the index shows for it. */
export function pageSections(p: string): PageSections {
  const info = pageInfo(p);
  const raw = readText(p);
  const kind = pageKind(p);
  const sections =
    kind === "html"
      ? htmlSections(raw, info.title).map(({ pretty: _, ...s }) => s)
      : markdownSections(raw, kind === "mdk", info.title);
  return { ...info, sections };
}
