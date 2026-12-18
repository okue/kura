// Small helpers shared by the pages kura renders: templates in assets/, breadcrumbs and the index page.

import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Config, Root } from "./config.ts";
import { buildIndex } from "./scan.ts";
import { TEXT } from "./text.ts";
import * as urls from "./urls.ts";
import { escapeHtml, readText, resolve } from "./util.ts";

/** kura's templates, CSS, JS and icon. Next to src/ and dist/, so both find them. */
export const ASSETS = resolve(fileURLToPath(new URL("../assets/", import.meta.url)));

/** Read a template from assets/. Read on every request, so edits show up without a restart. */
export function asset(name: string): string {
  return readText(path.join(ASSETS, name));
}

/** Replace each __NAME__ once. Text inserted for one placeholder is never scanned for others. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/__([A-Z]+)__/g, (m, name: string) => values[name] ?? m);
}

/** Links for root / folder / subfolder ... */
export function crumbs(root: Root, relDir: string): string {
  const out = [`<a href="${root.url()}">${escapeHtml(root.name)}</a>`];
  const parts = relDir.split("/").filter(Boolean);
  parts.forEach((part, i) => {
    out.push(`<a href="${root.url(`${parts.slice(0, i + 1).join("/")}/`)}">${escapeHtml(part)}</a>`);
  });
  return out.join('<span class="sep">/</span>');
}

/** JSON to put inside a <script>, where </ must not end it early. */
export function scriptJson(data: unknown): string {
  return JSON.stringify(data).replaceAll("</", "<\\/");
}

/** The script that defines DATA (roots → folders → files) for index.js. */
export function indexData(cfg: Config): string {
  return `const DATA = ${scriptJson(buildIndex(cfg))};`;
}

/** The index page around a <script> that defines DATA: inline under kura serve, a file in a static build. */
export function indexPage(dataScript: string): string {
  return fill(asset("index.html"), {
    BASE: urls.site().base,
    PLACEHOLDER: escapeHtml(TEXT.search_placeholder),
    TEXT: scriptJson(TEXT),
    SITE: scriptJson({ base: urls.site().base, static: urls.site().static }),
    DATA: dataScript,
  });
}
