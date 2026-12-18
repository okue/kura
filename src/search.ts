// `kura search`: find sections of the pages in the roots, ranked, in a few lines each.
//
// Every section is matched as text: a word of the query must appear in the section (its body, its headings, or the
// page's title, path, tags and type). Japanese and other text without spaces matches anywhere; a word that starts
// with a letter or digit must start a word in the text ("cach" finds "cache", not "ocache"). Sections that contain
// every word are ranked with BM25F: the title, headings, tags and path count more than the body, and only the body
// is weighed against its length, so a short section does not win on its title alone.
//
// Pages are split into sections once and kept in a cache file per root (~/.cache/kura/search), with the mtime and
// size of each file: a search reads only the files that changed since the last one.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Config, Root } from "./config.ts";
import { charsAfter, charsBefore, files, pageKind } from "./scan.ts";
import { type PageSections, pageSections, type Section } from "./sections.ts";
import { expand, oneLine, UserError } from "./util.ts";

// ---------------------------------------------------------------- the pages, cached on disk

/** A page in a root, split into sections. */
export interface Doc extends PageSections {
  root: Root;
  rel: string;
  file: string;
}

/** Bump when pageSections() changes what it returns, so old cache files are read again. */
const CACHE_VERSION = 1;

type Packed = [
  stamp: string,
  kind: PageSections["kind"],
  title: string,
  date: string,
  mtime: number,
  type: string,
  tags: string[],
  sections: [number, string[], string, number, number, string][],
];

function pack(stamp: string, d: PageSections): Packed {
  const secs = d.sections.map((s) => [s.level, s.heading, s.id, s.start, s.end, s.text] as Packed[7][number]);
  return [stamp, d.kind, d.title, d.date, d.mtime, d.type, d.tags, secs];
}

function unpack(p: Packed): PageSections {
  const [, kind, title, date, mtime, type, tags, secs] = p;
  const sections = secs.map(([level, heading, id, start, end, text]) => ({ level, heading, id, start, end, text }));
  return { kind, title, date, mtime, type, tags, sections };
}

export function cacheDir(): string {
  return path.join(expand(process.env.XDG_CACHE_HOME || "~/.cache"), "kura", "search");
}

function cacheFile(root: Root): string {
  const id = crypto.createHash("sha256").update(root.path).digest("hex").slice(0, 16);
  return path.join(cacheDir(), `${id}.json`);
}

function readCache(file: string, root: Root): Map<string, Packed> {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    if (data.version === CACHE_VERSION && data.root === root.path) return new Map(Object.entries(data.files));
  } catch {
    // no cache yet, or a broken one: start over
  }
  return new Map();
}

function writeCache(file: string, root: Root, entries: Map<string, Packed>): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ version: CACHE_VERSION, root: root.path, files: Object.fromEntries(entries) }),
    );
    fs.renameSync(tmp, file); // another kura reading the cache sees the old file or the new one, never half of it
  } catch {
    // a cache that cannot be written only makes the next search slower
  }
}

/** Every page in the roots, split into sections. Files changed since the last call are read again. */
export function loadDocs(cfg: Config): Doc[] {
  const docs: Doc[] = [];
  for (const root of cfg.roots) {
    const file = cacheFile(root);
    const old = readCache(file, root);
    const fresh = new Map<string, Packed>();
    let changed = false;
    let list: ReturnType<typeof files>;
    try {
      list = files(root);
    } catch {
      continue;
    }
    for (const [p, rel] of list) {
      if (!pageKind(p)) continue;
      try {
        const st = fs.statSync(p, { bigint: true });
        const stamp = `${st.mtimeNs}:${st.size}`;
        let packed = old.get(rel);
        if (!packed || packed[0] !== stamp) {
          packed = pack(stamp, pageSections(p));
          changed = true;
        }
        fresh.set(rel, packed);
        docs.push({ ...unpack(packed), root, rel, file: p });
      } catch {
        // deleted while scanning, or unreadable
      }
    }
    if (changed || fresh.size !== old.size) writeCache(file, root, fresh);
  }
  return docs;
}

// ---------------------------------------------------------------- the query

export interface Query {
  /** Words and "phrases" a section must contain, normalized. */
  terms: string[];
  /** -words: sections that contain one are left out. */
  not: string[];
  tags: string[];
  notTags: string[];
  types: string[];
  notTypes: string[];
  /** in:root/folder, matched against the start of root/path. */
  within: string[];
  notWithin: string[];
  /** after:YYYY-MM-DD (that day or later), before:YYYY-MM-DD (earlier days). Shorter prefixes work: after:2026-12. */
  after: string;
  before: string;
}

const FILTERS = ["tag", "type", "in", "after", "before"];
const TOKEN = new RegExp(`(-?)(?:(${FILTERS.join("|")}):)?(?:"([^"]*)"?|(\\S+))`, "gu");
const DATE = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/;

/** NFKC, lower case, whitespace runs as one space: full-width and half-width letters and digits match alike. */
export function normalize(s: string): string {
  return oneLine(s.normalize("NFKC").toLowerCase());
}

export function parseQuery(q: string): Query {
  const query: Query = {
    terms: [],
    not: [],
    tags: [],
    notTags: [],
    types: [],
    notTypes: [],
    within: [],
    notWithin: [],
    after: "",
    before: "",
  };
  for (const m of q.matchAll(TOKEN)) {
    const [, minus, filter, quoted, bare] = m;
    const value = normalize(quoted ?? bare ?? "");
    if (!value || value === "-") continue;
    const neg = minus === "-";
    if (filter === "after" || filter === "before") {
      if (!DATE.test(value)) throw new UserError(`${filter}: wants a date like 2026-12-01, not ${value}`);
      query[filter] = value;
    } else if (filter === "tag") {
      (neg ? query.notTags : query.tags).push(value.replace(/^#/, ""));
    } else if (filter === "type") {
      (neg ? query.notTypes : query.types).push(value);
    } else if (filter === "in") {
      (neg ? query.notWithin : query.within).push(value.replace(/^\/+/, ""));
    } else {
      (neg ? query.not : query.terms).push(value);
    }
  }
  return query;
}

function hasTag(doc: Doc, tag: string): boolean {
  return doc.tags.some((t) => {
    const n = normalize(t).replace(/^#/, "");
    return n === tag || n.startsWith(`${tag}/`);
  });
}

function keep(doc: Doc, q: Query): boolean {
  const where = normalize(`${doc.root.name}/${doc.rel}`);
  const type = normalize(doc.type);
  return (
    q.tags.every((t) => hasTag(doc, t)) &&
    !q.notTags.some((t) => hasTag(doc, t)) &&
    (!q.types.length || q.types.includes(type)) &&
    !q.notTypes.includes(type) &&
    (!q.within.length || q.within.some((w) => where.startsWith(w))) &&
    !q.notWithin.some((w) => where.startsWith(w)) &&
    (!q.after || doc.date >= q.after) &&
    (!q.before || doc.date < q.before)
  );
}

// ---------------------------------------------------------------- matching and ranking

const isAlnum = (c: number) => (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x7a); // after toLowerCase
const isUpper = (c: number) => c >= 0x41 && c <= 0x5a;
const isLower = (c: number) => c >= 0x61 && c <= 0x7a;

/** A field of a page or a section, as written and normalized. */
class Field {
  readonly text: string;
  readonly norm: string;
  /** Whether positions in norm are positions in text (NFKC and lower case rarely change the length). */
  readonly aligned: boolean;

  constructor(text: string) {
    this.text = text.normalize("NFKC");
    this.norm = this.text.toLowerCase();
    this.aligned = this.norm.length === this.text.length;
  }

  /** Where term starts in the text. A term that starts with a letter or digit must start a word. */
  find(term: string, from = 0): number {
    const word = isAlnum(term.charCodeAt(0));
    for (let i = this.norm.indexOf(term, from); i >= 0; i = this.norm.indexOf(term, i + 1)) {
      if (!word || i === 0 || !isAlnum(this.norm.charCodeAt(i - 1))) return i;
      // camelCase: "Hook" in "useHook" starts a word
      if (this.aligned && isLower(this.text.charCodeAt(i - 1)) && isUpper(this.text.charCodeAt(i))) return i;
    }
    return -1;
  }

  count(term: string, max = 50): number {
    let n = 0;
    for (let i = this.find(term); i >= 0 && n < max; i = this.find(term, i + 1)) n++;
    return n;
  }
}

/** How much a match counts in each field. */
const WEIGHTS = { title: 4, heading: 3, tags: 2, path: 2, body: 1 };
const K1 = 1.2;
const B = 0.75;
/** At most this many sections of one page are listed, so one long page does not fill the results. */
export const PER_PAGE = 3;

export interface Hit {
  doc: Doc;
  section: Section;
  score: number;
  snippet: string;
}

export interface Result {
  hits: Hit[];
  /** Matching sections, and the pages they are in, before the limit. */
  sections: number;
  pages: number;
  /** Whether a page had more matching sections than PER_PAGE. */
  capped: boolean;
}

interface DocFields {
  title: Field;
  path: Field;
  tags: Field;
}

const SNIPPET_BEFORE = 20;
const SNIPPET_AFTER = 60;

/** Up to 80 characters of the body around the first match of term (or its start), with … where it was cut. */
function snippet(body: Field, term: string | null): string {
  const text = body.aligned ? body.text : body.norm;
  const at = term === null ? -1 : body.find(term);
  const end = charsAfter(text, Math.max(at, 0), at < 0 ? SNIPPET_BEFORE + SNIPPET_AFTER : SNIPPET_AFTER);
  // near the end of the text, the characters not used after the match go before it
  const unused = at < 0 ? 0 : SNIPPET_AFTER - Array.from(text.slice(at, end)).length;
  let start = at < 0 ? 0 : charsBefore(text, at, SNIPPET_BEFORE + unused);
  // do not start in the middle of an English word
  if (start > 0 && /\w/.test(text[start - 1]) && /\w/.test(text[start])) {
    const space = text.indexOf(" ", start);
    if (space >= 0 && space < at) start = space + 1;
  }
  return (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
}

/** Rank the sections that match q, best first, at most limit of them. */
export function search(docs: Doc[], q: Query, limit = 10): Result {
  const kept = docs.filter((d) => keep(d, q));
  const newest = (a: Hit, b: Hit) =>
    a.doc.date !== b.doc.date ? (a.doc.date < b.doc.date ? 1 : -1) : b.doc.mtime - a.doc.mtime;

  // Only filters: the pages, newest first, each by its first section.
  if (!q.terms.length) {
    const hits = kept
      .filter((d) => d.sections.length)
      .map((doc) => ({
        doc,
        section: doc.sections[0],
        score: 0,
        snippet: snippet(new Field(doc.sections[0].text), null),
      }))
      .filter((h) => !q.not.some((t) => new Field(h.section.text).find(t) >= 0))
      .sort(newest);
    return { hits: hits.slice(0, limit), sections: hits.length, pages: hits.length, capped: false };
  }

  // Count every term in every field of every section: BM25 needs, for each term, how many sections contain it.
  const df = new Array<number>(q.terms.length).fill(0);
  let total = 0;
  let totalLength = 0;
  const matches: { doc: Doc; section: Section; body: Field; around: number[]; inBody: number[] }[] = [];
  for (const doc of kept) {
    const page: DocFields = {
      title: new Field(doc.title),
      path: new Field(`${doc.root.name}/${doc.rel}`),
      tags: new Field([...doc.tags, doc.type].join(" ")),
    };
    const pageTf = q.terms.map((t) => [page.title.count(t), page.path.count(t), page.tags.count(t)]);
    const pageNot = q.not.some((t) => page.title.find(t) >= 0 || page.path.find(t) >= 0 || page.tags.find(t) >= 0);
    for (const section of doc.sections) {
      total += 1;
      totalLength += section.text.length;
      const heading = new Field(section.heading.join(" › "));
      const body = new Field(section.text);
      let all = true;
      const around: number[] = [];
      const inBody: number[] = [];
      q.terms.forEach((t, i) => {
        const [title, where, tags] = pageTf[i];
        const a =
          WEIGHTS.title * title + WEIGHTS.path * where + WEIGHTS.tags * tags + WEIGHTS.heading * heading.count(t);
        const b = body.count(t);
        if (a + b > 0) df[i] += 1;
        else all = false;
        around.push(a);
        inBody.push(b);
      });
      // A heading with nothing under it but more headings: its subsections carry its heading and are listed instead.
      if (!all || pageNot || !section.text) continue;
      if (q.not.some((t) => heading.find(t) >= 0 || body.find(t) >= 0)) continue;
      matches.push({ doc, section, body, around, inBody });
    }
  }

  const average = totalLength / Math.max(total, 1) || 1;
  const idf = df.map((n) => Math.log(1 + (total - n + 0.5) / (n + 0.5)));
  const ranked: (Hit & { onlyPage: boolean })[] = matches.map(({ doc, section, body, around, inBody }) => {
    const lengthNorm = 1 - B + (B * section.text.length) / average;
    const score = around.reduce((sum, a, i) => {
      const f = a + (WEIGHTS.body * inBody[i]) / lengthNorm;
      return sum + (idf[i] * f * (K1 + 1)) / (f + K1);
    }, 0);
    // The snippet shows the rarest term that is in the body.
    let best: number | null = null;
    inBody.forEach((n, i) => {
      if (n && (best === null || idf[i] > idf[best])) best = i;
    });
    const onlyPage = best === null && section.heading.every((h) => q.terms.every((t) => new Field(h).find(t) < 0));
    return { doc, section, score, snippet: snippet(body, best === null ? null : q.terms[best]), onlyPage };
  });
  ranked.sort((a, b) => b.score - a.score || newest(a, b) || a.section.start - b.section.start);

  // Sections that match only through the page (its title, tags or path) are all alike: list the first one.
  const seen = new Set<Doc>();
  const listed = ranked.filter((h) => {
    if (!h.onlyPage) return true;
    if (seen.has(h.doc)) return false;
    seen.add(h.doc);
    return true;
  });
  const perPage = new Map<Doc, number>();
  const hits: Hit[] = [];
  for (const { onlyPage: _, ...h } of listed) {
    const n = perPage.get(h.doc) ?? 0;
    perPage.set(h.doc, n + 1);
    if (n < PER_PAGE && hits.length < limit) hits.push(h);
  }
  const capped = [...perPage.values()].some((n) => n > PER_PAGE);
  return { hits, sections: listed.length, pages: perPage.size, capped };
}

// ---------------------------------------------------------------- output

const LABEL_MAX = 100;

/** How a page is named in the output: root/path, or a path from here for folders given with --root. */
export function where(doc: Doc, prefixes: Map<Root, string>): string {
  const prefix = prefixes.get(doc.root) ?? doc.root.name;
  return `${prefix}/${doc.rel}`;
}

function label(h: Hit): string {
  const parts = Array.from([h.doc.title, ...h.section.heading].join(" › "));
  return parts.length > LABEL_MAX ? `${parts.slice(0, LABEL_MAX - 1).join("")}…` : parts.join("");
}

/** Two lines a hit: where it is and its headings, then its date and a snippet. */
export function formatText(result: Result, limit: number, prefixes: Map<Root, string>): string {
  const out: string[] = [];
  for (const h of result.hits) {
    out.push(`${where(h.doc, prefixes)}:${h.section.start}-${h.section.end}  ${label(h)}`);
    out.push(`  ${h.doc.date}${h.snippet ? ` · ${h.snippet}` : ""}`);
  }
  const shown = result.hits.length;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  let foot = `${shown} of ${plural(result.sections, "section")} in ${plural(result.pages, "page")}`;
  if (result.capped) foot += ` (${PER_PAGE} at most from one page)`;
  if (shown === limit && shown < result.sections) foot += `; more: --limit ${limit * 2}`;
  out.push(`${foot}. Read one: kura show PATH:LINES`);
  return `${out.join("\n")}\n`;
}

export function formatJson(result: Result, query: string, prefixes: Map<Root, string>, port: number | null): string {
  const results = result.hits.map((h) => {
    const anchor = h.section.id ? `#${encodeURIComponent(h.section.id)}` : "";
    return {
      path: where(h.doc, prefixes),
      file: h.doc.file,
      lines: [h.section.start, h.section.end],
      title: h.doc.title,
      heading: h.section.heading,
      ...(port === null ? {} : { url: `http://127.0.0.1:${port}${h.doc.root.url(h.doc.rel)}${anchor}` }),
      kind: h.doc.kind,
      date: h.doc.date,
      type: h.doc.type,
      tags: h.doc.tags,
      score: Math.round(h.score * 1000) / 1000,
      snippet: h.snippet,
    };
  });
  return `${JSON.stringify({ query, sections: result.sections, pages: result.pages, results })}\n`;
}
