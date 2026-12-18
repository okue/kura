// The URLs kura writes into its pages.
//
// kura serve answers every URL itself. `kura build` writes the same pages as static files instead, for GitHub Pages
// or any web server: the site may live under a prefix (GitHub Pages serves a project at /<repo>/), and a note
// x.md becomes the file x.md.html. Every URL in a page goes through here, so both cases come out right.

import { quote } from "./util.ts";

/** The files kura renders; a static build writes x.md as x.md.html. */
export const NOTE_EXTS = [".md", ".mdk"];
/**
 * Text that browsers download unless it comes as text/plain: Chrome downloads text/csv, and .toml has no type at all.
 * kura serve sends these as text/plain; a static build links to a copy x.csv.txt, which any web server sends so.
 */
export const TEXT_EXTS = [".csv", ".tsv", ".toml", ".yaml", ".yml", ".ini"];

export interface Site {
  /** Where the site starts; begins and ends with /. */
  base: string;
  /** Written by kura build: no server behind the pages. */
  static: boolean;
}

export const SERVE: Site = Object.freeze({ base: "/", static: false });
let current: Site = SERVE;

export function site(): Site {
  return current;
}

/** Write the URLs of s while fn runs. */
export function withSite<T>(s: Site, fn: () => T): T {
  const saved = current;
  current = s;
  try {
    return fn();
  } finally {
    current = saved;
  }
}

/** "kura", "/kura" and "/kura/" all mean /kura/. */
export function normalizeBase(base: string): string {
  const parts = base.split("/").filter(Boolean);
  return `/${parts.map((p) => `${p}/`).join("")}`;
}

function endsWithAny(path: string, exts: string[]): boolean {
  const lower = path.toLowerCase();
  return exts.some((e) => lower.endsWith(e));
}

export function isNote(path: string): boolean {
  return endsWithAny(path, NOTE_EXTS);
}

export function isText(path: string): boolean {
  return endsWithAny(path, TEXT_EXTS);
}

/**
 * The file a static build links path to: x.md.html for a note or report, x.csv.txt for text browsers download
 * (TEXT_EXTS), path itself for anything else.
 */
export function pageFile(path: string): string {
  if (isNote(path)) return `${path}.html`;
  return isText(path) ? textFile(path) : path;
}

/** The URL of a path in the site, such as "notes/a.md", "notes/dir/" or "_kura/assets/style.css". */
export function url(path = ""): string {
  const s = site();
  return s.base + quote(s.static ? pageFile(path) : path);
}

/**
 * The .txt copy a static build writes of a note's or report's source, and of a TEXT_EXTS file.
 *
 * Any web server sends .txt as text. GitHub Pages, for one, sends .mdk as application/octet-stream, which
 * browsers download.
 */
export function textFile(path: string): string {
  return `${path}.txt`;
}

/** The URL of the source of a note or report. */
export function rawUrl(path: string): string {
  const s = site();
  return s.static ? s.base + quote(textFile(path)) : `${s.base}${quote(path)}?raw=1`;
}
