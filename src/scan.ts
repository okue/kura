// Scanning the roots: the file list behind the index page, titles and dates, and full-text search.

import fs from "node:fs";
import path from "node:path";
import { loadAll } from "js-yaml";
import type { Config, FileEntry, Root } from "./config.ts";
import * as urls from "./urls.ts";
import {
  byCodePoint,
  isDir,
  isMapping,
  lines,
  oneLine,
  quote,
  readText,
  resolve,
  stem,
  strip,
  suffix,
  tilde,
  unescapeHtml,
  unquote,
  W,
  WS,
  within,
  words,
} from "./util.ts";

/** The three formats kura lists and renders. Every other file is served as is. */
export const PAGE_KINDS: Record<string, "md" | "mdk" | "html"> = {
  ".md": "md",
  ".mdk": "mdk",
  ".html": "html",
  ".htm": "html",
};

export function pageKind(p: string): "md" | "mdk" | "html" | undefined {
  return PAGE_KINDS[suffix(p).toLowerCase()];
}

// ---------------------------------------------------------------- the file list
//
// Every request needs the list of files, so it is kept per root and checked against the folder mtimes (see
// Root.scan): a few thousand stat calls instead of walking every folder again.

/**
 * Some file systems advance mtimes only every few milliseconds, so a folder changed twice in one tick keeps its
 * mtime. A list scanned that soon after a change is not trusted (git calls this "racy").
 */
const RACY_NS = 2_000_000_000n;

class Listing {
  readonly files: FileEntry[];
  readonly mtimes: Map<string, bigint>;
  readonly racy: boolean;
  /** Values computed from files, see derived(). */
  readonly derived = new Map<string, unknown>();

  constructor(files: FileEntry[], mtimes: Map<string, bigint>, racy: boolean) {
    this.files = files;
    this.mtimes = mtimes;
    this.racy = racy;
  }

  current(): boolean {
    if (this.racy) return false;
    try {
      for (const [d, m] of this.mtimes) if (fs.statSync(d, { bigint: true }).mtimeNs !== m) return false;
      return true;
    } catch {
      return false;
    }
  }
}

const listings = new Map<string, Listing>();

function listing(root: Root): Listing {
  const hit = listings.get(root.key);
  if (hit?.current()) return hit;
  const now = BigInt(Date.now()) * 1_000_000n;
  const [found, mtimes] = root.scan();
  const racy = [...mtimes.values()].some((m) => now - m < RACY_NS);
  const fresh = new Listing(found, mtimes, racy);
  listings.set(root.key, fresh);
  if (hit) forget(root, new Set(found.map(([p]) => p)));
  return fresh;
}

/** Root.walk(), reused while no folder in the root has changed. */
export function files(root: Root): FileEntry[] {
  return listing(root).files;
}

/** fn(files of the root), computed once per file list. */
export function derived<T>(root: Root, name: string, fn: (files: FileEntry[]) => T): T {
  const lst = listing(root);
  if (!lst.derived.has(name)) lst.derived.set(name, fn(lst.files));
  return lst.derived.get(name) as T;
}

// ---------------------------------------------------------------- reading and caching

const cache = new Map<string, { stamp: string; value: unknown }>();

/** Reuse fn(p) until the file's mtime or size changes. Throws if p cannot be read. */
export function cached<T>(kind: string, p: string, fn: (p: string) => T): T {
  const st = fs.statSync(p, { bigint: true });
  const stamp = `${st.mtimeNs}:${st.size}`;
  const key = `${kind}\0${p}`;
  const hit = cache.get(key);
  if (hit && hit.stamp === stamp) return hit.value as T;
  const value = fn(p);
  cache.set(key, { stamp, value });
  return value;
}

/** Drop cached values of files that left the root, so memory does not grow with every rename. */
function forget(root: Root, alive: Set<string>): void {
  const prefix = root.path + path.sep;
  for (const key of [...cache.keys()]) {
    const p = key.slice(key.indexOf("\0") + 1);
    if (p.startsWith(prefix) && !alive.has(p)) cache.delete(key);
  }
}

// ---------------------------------------------------------------- front matter

/** Parse one YAML document. Throws on broken YAML and on more than one document. Empty YAML gives null. */
export function loadYaml(text: string): unknown {
  // json: duplicate keys override earlier ones instead of failing, as in PyYAML.
  const docs = loadAll(text, { json: true });
  if (docs.length > 1) throw new Error("expected a single document");
  return docs.length ? docs[0] : null;
}

const FRONT_MATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$(?![\s\S]))/my;

/** Return [YAML front matter as an object, the rest]. Broken YAML counts as no front matter. */
export function splitFrontMatter(text: string): [Record<string, unknown>, string] {
  if (!text.startsWith("---")) return [{}, text];
  FRONT_MATTER_RE.lastIndex = 0;
  const m = FRONT_MATTER_RE.exec(text);
  if (!m) return [{}, text];
  let meta: unknown;
  try {
    meta = loadYaml(m[1]);
  } catch {
    meta = null;
  }
  return [isMapping(meta) ? meta : {}, text.slice(m[0].length)];
}

export function asStr(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") return JSON.stringify(v);
  return strip(String(v));
}

export function asList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(asStr).filter(Boolean);
  const s = asStr(v);
  return s ? [s] : [];
}

// ---------------------------------------------------------------- titles and dates

const TITLE_RE = /<title[^>]*>([\s\S]*?)<\/title>/i;
const H1_RE = /<h1[^>]*>([\s\S]*?)<\/h1>/i;
const TAG_RE = /<[^>]+>/g;
const MD_HEADING_RE = /^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const MD_ATTR_SPAN_RE = /\[([^\]]*)\]\{[^}]*\}/g; // .mdk's [text]{.ok}
const MD_LINE_MARK_RE = new RegExp(
  `^[ \\t]*(?:(?:>[ \\t]*)+(?:\\[!(?:${W}|-)+\\][+-]?[ \\t]*)?|#{1,6}[ \\t]+|[-*+][ \\t]+(?:\\[[ xX]\\][ \\t]+)?)`,
  "gmu",
);
const MD_TABLE_RULE_RE = /^[ \t]*\|?(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*(?::?-+:?)?[ \t]*$/gm;
const MD_EMPHASIS_RE = /\*\*|__|`+/g;
const NAME_DATE_RE = /^(\d{4})-?(\d{2})-?(\d{2})(?!\d)/;

/** HTML fragment → plain text on one line. */
export function clean(fragment: string): string {
  return oneLine(unescapeHtml(fragment.replace(TAG_RE, "")));
}

function htmlTitle(p: string): string {
  const fd = fs.openSync(p, "r");
  let head: string;
  try {
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    head = buf.subarray(0, n).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
  for (const rx of [TITLE_RE, H1_RE]) {
    const m = rx.exec(head);
    if (m && clean(m[1])) return clean(m[1]);
  }
  return "";
}

/** The text of the first `# heading`, skipping code blocks. */
export function mdHeading(body: string): string {
  let fence = false;
  for (const line of lines(body)) {
    const trimmed = line.replace(new RegExp(`^${WS}+`, "u"), "");
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      fence = !fence;
      continue;
    }
    const m = fence ? null : MD_HEADING_RE.exec(line);
    if (m) {
      const text = clean(m[1].replace(MD_ATTR_SPAN_RE, "$1"));
      return text.replaceAll("**", "").replaceAll("`", "");
    }
  }
  return "";
}

/** The date a file name starts with (20261215_x.html, 2026-12-15-x.md), as YYYY-MM-DD. */
export function nameDate(name: string): string {
  const m = NAME_DATE_RE.exec(name);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[3]) >= 1 && Number(m[3]) <= 31) {
    return `${m[1]}-${m[2]}-${m[3]}`;
  }
  return "";
}

/** The local date of a time in milliseconds, as YYYY-MM-DD. */
function localDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface PageInfo {
  kind: "md" | "mdk" | "html";
  title: string;
  date: string;
  mtime: number;
  type: string;
  tags: string[];
}

/** What the index shows for one md / mdk / html file. */
export function pageInfo(p: string): PageInfo {
  const kind = pageKind(p) as PageInfo["kind"];
  const st = fs.statSync(p);
  let meta: Record<string, unknown> = {};
  let title: string;
  if (kind === "html") {
    title = htmlTitle(p) || path.basename(p);
  } else {
    let body: string;
    [meta, body] = splitFrontMatter(readText(p));
    // Like Obsidian, a note's title is its file name. A report's title is its first heading.
    title = kind === "md" ? stem(p) : mdHeading(body) || stem(p);
  }
  const key = ["updated", "date", "created"].find((k) => asStr(meta[k]));
  const metaDate = key ? Array.from(asStr(meta[key])).slice(0, 10).join("") : "";
  return {
    kind,
    title,
    date: nameDate(path.basename(p)) || metaDate || localDate(st.mtimeMs),
    mtime: st.mtimeMs / 1000,
    type: asStr(meta.type),
    tags: asList(meta.tags),
  };
}

// ---------------------------------------------------------------- the index

export interface PageEntry extends PageInfo {
  path: string;
  name: string;
  href: string;
}

export interface OtherEntry {
  path: string;
  name: string;
  href: string;
  ext: string;
  size: number;
}

export interface Folder {
  dir: string;
  pages: PageEntry[];
  others: OtherEntry[];
}

export interface IndexRoot {
  name: string;
  path: string;
  missing: boolean;
  folders: Folder[];
}

/** root → folders → files. Files in a folder are newest first. */
export function buildIndex(cfg: Config): { roots: IndexRoot[] } {
  const roots: IndexRoot[] = [];
  for (const root of cfg.roots) {
    // A static build is published: it must not show where the roots are on this machine.
    const where = urls.site().static ? "" : tilde(root.path);
    const entry: IndexRoot = { name: root.name, path: where, missing: !isDir(root.path), folders: [] };
    roots.push(entry);
    if (entry.missing) continue;
    const folders = new Map<string, Folder>();
    for (const [p, rel] of files(root)) {
      const cut = rel.lastIndexOf("/");
      const folder = cut < 0 ? "" : rel.slice(0, cut);
      const name = rel.slice(cut + 1);
      let f = folders.get(folder);
      if (!f) {
        f = { dir: folder, pages: [], others: [] };
        folders.set(folder, f);
      }
      const ext = suffix(p).toLowerCase();
      try {
        if (ext in PAGE_KINDS) {
          const info = cached("info", p, pageInfo);
          f.pages.push({ ...info, path: `${root.name}/${rel}`, name, href: root.url(rel) });
        } else {
          const size = fs.statSync(p).size;
          f.others.push({ path: `${root.name}/${rel}`, name, href: root.url(rel), ext: ext.slice(1), size });
        }
      } catch {
        // deleted while scanning
      }
    }
    for (const f of folders.values()) {
      f.pages.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : b.mtime - a.mtime));
    }
    entry.folders = [...folders.keys()].sort(byCodePoint).map((k) => folders.get(k) as Folder);
  }
  return { roots };
}

// ---------------------------------------------------------------- search

const SCRIPT_STYLE_RE = new RegExp(`<(script|style)(?!${W})[\\s\\S]*?</\\1${WS}*>`, "giu");

/** Markdown (.md, or .mdk with report: true) without front matter, link syntax and markers, on one line. */
export function markdownText(raw: string, report = false): string {
  raw = splitFrontMatter(raw)[1];
  raw = raw.replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2"); // [[name|alias]] → alias
  raw = raw.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1"); // [text](url) → text
  if (report) raw = raw.replace(MD_ATTR_SPAN_RE, "$1").replace(TAG_RE, " ");
  raw = raw.replace(MD_LINE_MARK_RE, ""); // headings, quotes, callouts and list markers
  raw = raw.replace(MD_TABLE_RULE_RE, "").replaceAll("|", " ");
  raw = raw.replace(MD_EMPHASIS_RE, "");
  return oneLine(raw);
}

/** The searchable text: HTML without tags, Markdown without front matter and link syntax. */
export function plainText(p: string): string {
  const raw = readText(p);
  const ext = suffix(p).toLowerCase();
  if (ext === ".html" || ext === ".htm") {
    return oneLine(unescapeHtml(raw.replace(SCRIPT_STYLE_RE, " ").replace(TAG_RE, " ")));
  }
  return markdownText(raw, ext === ".mdk");
}

export interface CorpusDoc {
  path: string;
  text: string;
}

/** The plain text of every page: what search() looks through, and what a static build searches in the browser. */
export function searchCorpus(cfg: Config): CorpusDoc[] {
  const out: CorpusDoc[] = [];
  for (const root of cfg.roots) {
    if (!isDir(root.path)) continue;
    for (const [p, rel] of files(root)) {
      if (!pageKind(p)) continue;
      try {
        out.push({ path: `${root.name}/${rel}`, text: cached("plain", p, plainText) });
      } catch {
        // deleted while scanning
      }
    }
  }
  return out;
}

/**
 * Files in any root whose text contains every word of q, ignoring case.
 *
 * index.js does the same for a static build (searchCorpus); keep the two alike.
 */
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** The index n characters (code points) before i in s. */
export function charsBefore(s: string, i: number, n: number): number {
  for (; n > 0 && i > 0; n--) i -= i >= 2 && isLow(s.charCodeAt(i - 1)) && isHigh(s.charCodeAt(i - 2)) ? 2 : 1;
  return i;
}

/** The index n characters (code points) after i in s. */
export function charsAfter(s: string, i: number, n: number): number {
  for (; n > 0 && i < s.length; n--) i += isHigh(s.charCodeAt(i)) && isLow(s.charCodeAt(i + 1)) ? 2 : 1;
  return i;
}

export function search(cfg: Config, q: string): { path: string; snippet: string }[] {
  const terms = words(q.toLowerCase());
  if (!terms.length) return [];
  const results: { path: string; snippet: string }[] = [];
  for (const doc of searchCorpus(cfg)) {
    const text = doc.text;
    const low = text.toLowerCase();
    if (!terms.every((t) => low.includes(t))) continue;
    // 40 characters before the first word and 100 from it, counted in characters so an emoji is never cut in half.
    const i = low.indexOf(terms[0]);
    const start = charsBefore(text, i, 40);
    const end = charsAfter(text, i, 100);
    const snippet = (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
    results.push({ path: doc.path, snippet });
  }
  return results;
}

// ---------------------------------------------------------------- file:// links

const FILE_LINK_RE = /file:\/\/(\/[^\s)>"'\]`]+)/g;

function fileLinks(p: string): Set<string> {
  return new Set([...readText(p).matchAll(FILE_LINK_RE)].map((m) => unquote(m[1])));
}

/** Files that notes (.md) link to with file://. Only these can be opened through /_kura/local. */
export function localLinkTargets(cfg: Config): Set<string> {
  const found = new Set<string>();
  for (const root of cfg.roots) {
    if (!isDir(root.path)) continue;
    for (const [p] of files(root)) {
      if (suffix(p).toLowerCase() !== ".md") continue;
      for (const target of cached("file_links", p, fileLinks)) found.add(target);
    }
  }
  return found;
}

// ---------------------------------------------------------------- links between notes

const WIKILINK_RE = /!?\[\[([^\]|#\n]+)/g;
const LINK_URL_RE = /\]\(\s*<?([^)\s>]+)|\b(?:href|src)\s*=\s*["']([^"']+)/g;

/** The path of a URL, as urllib's urlsplit() finds it. */
export function urlPath(u: string): string {
  const m = /^(?:[A-Za-z][A-Za-z0-9+.-]*:)?(?:\/\/[^/?#]*)?([^?#]*)/.exec(u);
  return m ? m[1] : "";
}

/**
 * The names a note links to: the last part of every [[wikilink]] and link URL.
 *
 * [[Note]] and [[Note.md]] both give "Note"; ./img/a.png gives "a.png". Backlinks compare these with file names,
 * the way wikilinks are resolved (folders do not matter).
 */
export function linkNames(p: string): Set<string> {
  const text = readText(p);
  const names = new Set<string>();
  for (const m of text.matchAll(WIKILINK_RE)) {
    const name = strip(m[1]).split("/").pop() as string;
    names.add(urls.isNote(name) && suffix(name) ? stem(name) : name);
  }
  for (const m of text.matchAll(LINK_URL_RE)) {
    const p2 = unquote(urlPath(m[1] ?? m[2]));
    if (p2) names.add(p2.split("/").pop() as string);
  }
  return names;
}

/** Link name → the notes in the root that link to it, in file order. Reads the links of every note. */
export function linkers(root: Root): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [q, other] of files(root)) {
    if (!urls.isNote(q)) continue;
    let names: Set<string>;
    try {
      names = cached("links", q, linkNames);
    } catch {
      continue;
    }
    for (const name of names) {
      const list = out.get(name);
      if (list) list.push(other);
      else out.set(name, [other]);
    }
  }
  return out;
}

/**
 * Notes in the same root that link to rel, by [[name]] or by a link to its file name.
 *
 * byName is linkers(root). A caller that renders many pages at once (kura build) reads it once and passes it.
 */
export function backlinks(root: Root, rel: string, byName?: Map<string, string[]>): string[] {
  const name = rel.split("/").pop() as string;
  const keys = urls.isNote(rel) && suffix(name) ? [name, stem(name)] : [name];
  const table = byName ?? linkers(root);
  const found = new Set<string>();
  for (const key of keys) for (const other of table.get(key) ?? []) if (other !== rel) found.add(other);
  if (found.size < 2) return [...found];
  const order = derived(root, "order", (fs2) => new Map(fs2.map(([, r], i) => [r, i])));
  return [...found].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}

// ---------------------------------------------------------------- warming up

/** Fill the caches a little at a time, so the first index and search are fast too and requests are not held up. */
export async function warm(cfg: Config): Promise<void> {
  const pause = () => new Promise((r) => setImmediate(r));
  for (const root of cfg.roots) {
    if (!isDir(root.path)) continue;
    let n = 0;
    for (const [p] of files(root)) {
      if (!pageKind(p)) continue;
      try {
        cached("info", p, pageInfo);
        cached("plain", p, plainText);
      } catch {
        // deleted meanwhile
      }
      if (++n % 50 === 0) await pause();
    }
  }
}

/**
 * The kura URL of a local file: its URL in a root if it is in one, otherwise /_kura/local.
 *
 * null in a static build (kura build): there is no server to hand out files outside the roots.
 */
export function localUrl(cfg: Config, file: string): string | null {
  const resolved = resolve(file);
  for (const root of cfg.roots) {
    if (within(resolved, root.path)) return root.url(path.relative(root.path, resolved).split(path.sep).join("/"));
  }
  if (urls.site().static) return null;
  return `${urls.url("_kura/local")}?p=${quote(file)}`;
}
