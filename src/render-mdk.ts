// Show an .mdk report in kura: the exported page (see mdk.ts) plus a bar on top.
//
// `kura export` refuses to write a report that breaks the rules. kura is for reading, so it shows the page anyway,
// with the violations in a banner under the bar.

import fs from "node:fs";
import path from "node:path";
import type { Root } from "./config.ts";
import * as mdk from "./mdk.ts";
import { ASSETS, crumbs } from "./pages.ts";
import { t } from "./text.ts";
import * as urls from "./urls.ts";
import { escapeHtml } from "./util.ts";

/** The only things kura adds to an .mdk page. Report pages are light only, so these are too. */
export const BAR_STYLE = `<style>
#kura-bar { display: flex; align-items: center; gap: 8px; padding: 6px 20px; background: #f6f8fa;
  border-bottom: 1px solid #d0d7de; color: #656d76;
  font: 13px/1.6 -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif; }
#kura-bar a { color: #656d76; text-decoration: none; }
#kura-bar a:hover { color: #2f6fb5; text-decoration: underline; }
#kura-bar .kura-brand { font-weight: 700; color: #1f2328; margin-right: 8px; }
#kura-bar .sep { margin: 0 6px; color: #d0d7de; }
#kura-bar .kura-spacer { flex: 1; }
#kura-errors { padding: 10px 20px; background: #fff5d6; border-bottom: 1px solid #e9c46a; color: #5c4400;
  font: 13px/1.6 -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif; }
#kura-errors ul { margin: 4px 0 0; padding-left: 20px; }
#kura-errors code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
@media print { #kura-bar, #kura-errors { display: none; } }
</style>`;

function dirOf(rel: string): string {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
}

function barHtml(root: Root, rel: string, errors: mdk.Problem[]): string {
  const bar =
    '<div id="kura-bar">' +
    `<a class="kura-brand" href="${urls.url()}">kura</a>` +
    `<span>${crumbs(root, dirOf(rel))}</span>` +
    '<span class="kura-spacer"></span>' +
    `<a href="${escapeHtml(urls.rawUrl(`${root.name}/${rel}`))}">${t("source")}</a>` +
    "</div>";
  if (!errors.length) return bar;
  let items = "";
  for (const [line, message] of errors) {
    const where = line ? `<code>${t("line", { n: line })}</code> ` : "";
    items += `<li>${where}${escapeHtml(message)}</li>`;
  }
  const title = errors.length === 1 ? t("mdk_errors_one") : t("mdk_errors_many", { n: errors.length });
  return `${bar}<div id="kura-errors"><b>${title}</b> ${escapeHtml(t("mdk_errors_hint"))}<ul>${items}</ul></div>`;
}

/** Put head before </head> and body right after <body>. */
export function inject(page: string, head: string, body: string): string {
  let out = page;
  let found = false;
  out = out.replace(/<\/head\s*>/i, (m) => {
    found = true;
    return head + m;
  });
  let bodyText = found ? body : head + body;
  found = false;
  out = out.replace(/<body\b[^>]*>/i, (m) => {
    found = true;
    return m + bodyText;
  });
  if (!found) {
    out = bodyText + out;
    bodyText = "";
  }
  return out;
}

/** The report with kura's bar (and the rule violations, if any), and the violations. */
export function renderPage(file: string, rel: string, root: Root): [string, mdk.Problem[]] {
  const [out, report] = mdk.render(file);
  const icon = `<link rel="icon" href="${escapeHtml(urls.url("favicon.svg"))}" type="image/svg+xml">`;
  return [inject(out, icon + BAR_STYLE, barHtml(root, rel, report.errors)), report.errors];
}

/** Rendered .mdk pages, reused until the file or the template changes. */
export class MdkPages {
  private readonly pages = new Map<string, { stamp: string; page: string }>();

  private stamp(file: string): string {
    const st = fs.statSync(file, { bigint: true });
    const templates = [mdk.TEMPLATE, mdk.MERMAID].map((name) => fs.statSync(path.join(ASSETS, name)).mtimeMs);
    return [st.mtimeNs, st.size, ...templates].join(":");
  }

  page(file: string, rel: string, root: Root): string {
    const stamp = this.stamp(file);
    const hit = this.pages.get(file);
    if (hit && hit.stamp === stamp) return hit.page;
    const [page] = renderPage(file, rel, root);
    this.pages.set(file, { stamp, page });
    return page;
  }
}
