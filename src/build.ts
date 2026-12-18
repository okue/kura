// kura build: write the roots as a static site, for GitHub Pages or any web server.
//
// The pages are the ones kura serve shows, rendered ahead of time:
//
//     <out>/index.html, <out>/<root>/<dir>/index.html   the index (index.js picks the folder from the URL)
//     <out>/<root>/note.md.html                         a note or report, rendered
//     <out>/<root>/note.md.txt                          its source as text (the Source link)
//     <out>/<root>/data.csv.txt                         text that browsers download (urls.TEXT_EXTS), as .txt
//     <out>/<root>/anything else                        copied as is, note.md and data.csv too
//     <out>/_kura/data.js                               the file list, shared by every index page
//     <out>/_kura/sections.json                         the sections of every page, searched in the browser
//     <out>/_kura/assets/                               CSS and JS
//     <out>/.nojekyll                                   GitHub Pages: serve the files as they are
//
// A published site must not leak this machine: file:// links to files outside the roots are dropped, and the index
// does not show where the roots are. Everything inside the roots is published, so build only what may be public.

import fs from "node:fs";
import path from "node:path";
import { type Config, ConfigError } from "./config.ts";
import * as pages from "./pages.ts";
import * as renderMd from "./render-md.ts";
import * as renderMdk from "./render-mdk.ts";
import { files, linkers, pageKind } from "./scan.ts";
import { staticIndex } from "./search.ts";
import * as urls from "./urls.ts";
import { byCodePoint, isDir, isFile, repr, resolve, within, writeText } from "./util.ts";

/** Marks a folder that kura build wrote, so a rebuild may empty it. */
export const MARKER = ".kura-build";
const HREF_RE = /(\shref=")([^"]*)(")/g;
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

export class Result {
  pages = 0;
  files = 0;
  /** .mdk reports that break the rules, and skipped files. */
  problems: string[] = [];
}

/** The output folder, resolved. Refuses one that would lose data or feed itself into the next build. */
function checkOut(out: string, cfg: Config): string {
  const target = resolve(out);
  for (const r of cfg.roots) {
    if (within(target, r.path)) {
      throw new ConfigError(
        `the output folder ${target} is inside the root ${repr(r.name)}; pick one outside the roots`,
      );
    }
    if (within(r.path, target)) {
      throw new ConfigError(`the output folder ${target} contains the root ${repr(r.name)}; pick another one`);
    }
  }
  if (fs.existsSync(target) && !isDir(target)) throw new ConfigError(`${target} is not a folder`);
  if (isDir(target) && fs.readdirSync(target).length && !isFile(path.join(target, MARKER))) {
    throw new ConfigError(`${target} is not empty and was not written by kura build; pick an empty or new folder`);
  }
  return target;
}

/**
 * Point a relative link to a note or report at the page a static build writes for it.
 *
 * "../b.md#x" becomes "../b.md.html#x". Links with a scheme, absolute paths and fragments stay as they are.
 */
export function staticHref(href: string): string {
  if (!href || href.startsWith("/") || href.startsWith("#") || SCHEME_RE.test(href)) return href;
  const m = /^([^?#]*)([\s\S]*)$/.exec(href) as RegExpExecArray;
  return urls.pageFile(m[1]) + m[2];
}

/** Point relative links to notes and reports (../b.md) at the pages this build writes (../b.md.html). */
export function staticLinks(page: string): string {
  return page.replace(HREF_RE, (_m, a: string, href: string, b: string) => a + staticHref(href) + b);
}

/** The folders of a path relative to a root, from the nearest up to the root itself (""). */
function parents(rel: string): string[] {
  const parts = rel.split("/");
  const out: string[] = [];
  for (let i = parts.length - 1; i > 0; i--) out.push(parts.slice(0, i).join("/"));
  out.push("");
  return out;
}

/** Sort folders as paths: by their parts, so "a/b" comes before "a-b". */
function byParts(a: string, b: string): number {
  const x = a ? a.split("/") : [];
  const y = b ? b.split("/") : [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const c = byCodePoint(x[i], y[i]);
    if (c) return c;
  }
  return x.length - y.length;
}

export function build(cfg: Config, out: string, base = "/"): Result {
  const target = checkOut(out, cfg);
  if (isDir(target)) fs.rmSync(target, { recursive: true, force: true }); // checkOut made sure it is an earlier build
  writeText(path.join(target, MARKER), "Written by kura build. The next build empties this folder.\n");
  writeText(path.join(target, ".nojekyll"), "");
  fs.cpSync(pages.ASSETS, path.join(target, "_kura", "assets"), {
    recursive: true,
    preserveTimestamps: true,
    filter: (src) => !src.endsWith(".html") && !src.endsWith(".d.ts"),
  });
  fs.copyFileSync(path.join(pages.ASSETS, "favicon.svg"), path.join(target, "favicon.svg"));

  const result = new Result();
  urls.withSite({ base: urls.normalizeBase(base), static: true }, () => {
    // The file list is large; every folder's index page loads it from one file instead of carrying a copy.
    writeText(path.join(target, "_kura", "data.js"), `${pages.indexData(cfg)}\n`);
    const indexHtml = pages.indexPage(`<script src="${urls.url("_kura/data.js")}"></script>`);
    writeText(path.join(target, "index.html"), indexHtml);
    for (const root of cfg.roots) {
      if (!isDir(root.path)) {
        result.problems.push(`${root.name}: ${root.path} not found, skipped`);
        continue;
      }
      const byName = linkers(root); // once per root, not once per note
      const folders = new Set<string>([""]);
      const at = (rel: string) => path.join(target, root.name, ...rel.split("/"));
      for (const [p, rel] of files(root)) {
        for (const folder of parents(rel)) folders.add(folder);
        fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
        try {
          fs.copyFileSync(p, at(rel));
        } catch (e) {
          result.problems.push(`${root.name}/${rel}: ${(e as NodeJS.ErrnoException).code ?? e}, skipped`);
          continue;
        }
        result.files += 1;
        const kind = pageKind(p);
        let page: string;
        let errors: [number | null, string][] = [];
        if (kind === "md") page = renderMd.page(p, rel, root, cfg, byName);
        else if (kind === "mdk") [page, errors] = renderMdk.renderPage(p, rel, root);
        else {
          if (urls.isText(rel)) fs.copyFileSync(p, at(urls.textFile(rel))); // the index links to the copy
          continue;
        }
        fs.copyFileSync(p, at(urls.textFile(rel)));
        writeText(at(urls.pageFile(rel)), staticLinks(page));
        result.pages += 1;
        for (const [line, msg] of errors) result.problems.push(`${root.name}/${rel}:${line || "?"}: ${msg}`);
      }
      // The index again at every folder URL, so <base><root>/<dir>/ works on reload too.
      for (const folder of [...folders].sort(byParts)) {
        const index = at(folder ? `${folder}/index.html` : "index.html");
        if (fs.existsSync(index)) {
          // the root has its own index.html there
          const rel = folder ? `${folder}/index.html` : "index.html";
          result.problems.push(`${root.name}/${rel}: the folder URL shows this file, not the index`);
        } else {
          writeText(index, indexHtml);
        }
      }
    }
    writeText(path.join(target, "_kura", "sections.json"), JSON.stringify(staticIndex(cfg)));
  });
  return result;
}
