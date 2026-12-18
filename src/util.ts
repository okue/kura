// Small helpers shared by every module: HTML escaping, URL quoting, paths and text.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeHTML } from "entities";

/** A word character in any script, as in `\w` of Python (JavaScript's `\w` is ASCII only). Use with the u flag. */
export const W = "[\\p{L}\\p{N}_]";
/** Whitespace as Python's str.isspace() sees it. JavaScript's `\s` also takes U+FEFF and leaves out \x1c-\x1f. */
export const WS = "[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";

const WS_RUN = new RegExp(`${WS}+`, "gu");
const WS_EDGES = new RegExp(`^${WS}+|${WS}+$`, "gu");
// biome-ignore lint/suspicious/noControlCharactersInRegex: the line breaks of Python's str.splitlines
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;

/** Remove whitespace at both ends. */
export function strip(s: string): string {
  return s.replace(WS_EDGES, "");
}

/** Collapse every run of whitespace to one space and strip the ends. */
export function oneLine(s: string): string {
  return strip(s.replace(WS_RUN, " "));
}

/** Split on runs of whitespace, dropping empty parts. */
export function words(s: string): string[] {
  return strip(s).split(WS_RUN).filter(Boolean);
}

/** The lines of s, split the way Python's str.splitlines() does. */
export function lines(s: string): string[] {
  const out = s.split(LINE_BREAK);
  if (out.length > 1 && out[out.length - 1] === "") out.pop();
  return s === "" ? [] : out;
}

/** HTML-escape &, <, >, " and '. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

/** Decode HTML character references, named ones included. */
export function unescapeHtml(s: string): string {
  return s.includes("&") ? decodeHTML(s) : s;
}

const SAFE = /[A-Za-z0-9_.\-~/]/;

/** Percent-encode s as UTF-8, keeping letters, digits, `_.-~` and the characters in safe. */
export function quote(s: string, safe = "/"): string {
  let out = "";
  for (const ch of s) {
    if ((SAFE.test(ch) && (ch !== "/" || safe.includes("/"))) || safe.includes(ch)) {
      out += ch;
    } else {
      for (const b of Buffer.from(ch, "utf8")) out += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return out;
}

/** Decode %XX escapes as UTF-8. Broken escapes stay as they are and invalid bytes become U+FFFD. */
export function unquote(s: string): string {
  if (!s.includes("%")) return s;
  return s.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const bytes = Buffer.from(run.replace(/%/g, ""), "hex");
    return bytes.toString("utf8");
  });
}

/** A string as Python's repr() writes it: in quotes, with non-printable characters escaped. */
export function repr(s: string): string {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = q;
  for (const ch of s) {
    if (ch === "\\" || ch === q) out += `\\${ch}`;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch !== " " && /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u.test(ch)) {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp < 0x100) out += `\\x${cp.toString(16).padStart(2, "0")}`;
      else if (cp < 0x10000) out += `\\u${cp.toString(16).padStart(4, "0")}`;
      else out += `\\U${cp.toString(16).padStart(8, "0")}`;
    } else out += ch;
  }
  return out + q;
}

/** Compare strings by code point, as Python sorts them. */
export function byCodePoint(a: string, b: string): number {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.codePointAt(i) ?? 0;
    const y = b.codePointAt(i) ?? 0;
    if (x !== y) return x - y;
    if (x > 0xffff) i++;
  }
  return a.length - b.length;
}

// ---------------------------------------------------------------- paths

/** The extension of a file name, with the dot: "" for "name", ".bashrc" and "name.". */
export function suffix(p: string): string {
  const name = path.basename(p);
  const i = name.lastIndexOf(".");
  return i > 0 && i < name.length - 1 ? name.slice(i) : "";
}

/** The file name without its extension. */
export function stem(p: string): string {
  const name = path.basename(p);
  const ext = suffix(name);
  return ext ? name.slice(0, -ext.length) : name;
}

/** Make p absolute and resolve symlinks as far as the path exists, like Python's Path.resolve(). */
export function resolve(p: string): string {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    const parent = path.dirname(abs);
    return parent === abs ? abs : path.join(resolve(parent), path.basename(abs));
  }
}

/** Whether p is base or inside it. Both are absolute. */
export function within(p: string, base: string): boolean {
  return p === base || p.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
}

/** Expand a leading ~ to the home directory. */
export function expandUser(p: string): string {
  return p === "~" || p.startsWith("~/") ? os.homedir() + p.slice(1) : p;
}

/** Expand ~ and resolve. */
export function expand(p: string): string {
  return resolve(expandUser(p));
}

/** Shorten a path under the home directory to ~/... */
export function tilde(p: string): string {
  const home = os.homedir();
  if (p === home) return "~/.";
  return within(p, home) ? `~/${path.relative(home, p).split(path.sep).join("/")}` : p;
}

/** Whether p is a folder (following links). */
export function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Whether p is a file (following links). */
export function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Whether something exists at p, a broken link included. */
export function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Line ends written as \r\n or \r become \n, as when Python reads a text file. */
function universalNewlines(s: string): string {
  return s.includes("\r") ? s.replace(/\r\n?/g, "\n") : s;
}

/** Read a text file as UTF-8, replacing invalid bytes. */
export function readText(p: string): string {
  return universalNewlines(fs.readFileSync(p).toString("utf8"));
}

/** Read a text file as UTF-8, failing on invalid bytes. */
export function readTextStrict(p: string): string {
  return universalNewlines(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(p)));
}

/** Write a file as UTF-8, making its folder first. */
export function writeText(p: string, text: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, "utf8");
}

/** Python truthiness: None, False, 0, "", [] and {} are false. */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "" || v === 0n) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object" && !(v instanceof Date)) return Object.keys(v).length > 0;
  return true;
}

/** Whether v is a plain mapping (a YAML or TOML table). */
export function isMapping(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);
}

/** A problem to report to the user in one line, without a stack trace. */
export class UserError extends Error {}
