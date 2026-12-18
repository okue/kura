import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as mdk from "../src/mdk.ts";
import { tmpDir } from "./helpers.ts";

const CATALOG = path.resolve(import.meta.dirname, "../examples/demo/catalog.mdk");

function render(body: string, embedBase: string | null = null): [string, mdk.Problem[]] {
  const [page, report] = mdk.renderText(`---\ndate: 2026-12-16\n---\n\n# Title\n\n${body}`, embedBase);
  return [page, report.errors];
}

test("the catalog has no errors", () => {
  const [page, report] = mdk.render(CATALOG);
  assert.deepEqual(report.errors, []);
  assert.ok(
    page.includes('<nav class="toc"') && page.includes('<pre class="mermaid">') && page.includes("mermaid.esm"),
  );
});

test("page structure", () => {
  const [page, errors] = render("## A\n\n> [!tip] Good\n> text\n\n| a |\n|---|\n| [x]{.ok} |\n");
  assert.deepEqual(errors, []);
  assert.ok(page.includes("<html>") && page.includes("<title>Title</title>") && page.includes("2026-12-16"));
  assert.ok(page.includes('<div class="callout ok">\n<div class="callout-title">Good</div>'));
  assert.ok(page.includes('<div class="table-wrap"><table>') && page.includes('<span class="ok">x</span>'));
  assert.ok(!page.includes("mermaid.esm")); // no diagrams, no script
});

const VIOLATIONS: [string, string][] = [
  ['<div style="color:red">x</div>\n', "style"],
  ["<script>alert(1)</script>\n", "<script>"],
  ['<span class="nope">x</span>\n', "'nope'"],
  ["> [!nope] x\n", "[!nope]"],
  ["[a](file:///etc/passwd)\n", "file:///etc/passwd"],
  ["[a]{.bad} outside a table\n", "table cells"],
  ["| a | b |\n|---|---|\n| x | [k]{.key} |\n", "first cell"],
  ["```mermaid\nflowchart LR\n  A --> B\n  style A fill:#f00\n```\n", "colors or shapes"],
  ["```mermaid\nflowchart LR\n  A:::pink --> B\n```\n", "'pink'"],
  ["#### Too deep\n", "h1 to h4"],
  ["# Second title\n", "exactly one h1"],
];

for (const [body, needle] of VIOLATIONS) {
  test(`rule violation: ${JSON.stringify(body)}`, () => {
    const [, errors] = render(body);
    assert.ok(
      errors.some(([, message]) => message.includes(needle)),
      JSON.stringify(errors),
    );
  });
}

test("error lines are sorted and point at the source", () => {
  const [, errors] = render("<b style='x'>a</b>\n\n#### deep\n");
  assert.deepEqual(
    errors.map(([line]) => line),
    [7, 9],
  );
});

test("problems in table cells have the line of their row", () => {
  const [, errors] = render("| a |\n|---|\n| ok |\n| <b style='x'>b</b> |\n");
  assert.deepEqual(
    errors.map(([line]) => line),
    [10],
  );
});

test("messages", () => {
  const [, errors] = render("> [!nope] x\n");
  assert.ok(errors[0][1].startsWith("There is no callout type [!nope]"));
});

test("the source survives a round trip", () => {
  const text = "---\ndate: 2026-12-16\n---\n\n# T\n\n</script> & {{body}}\n";
  const [page] = mdk.renderText(text);
  assert.equal(mdk.extractSource(page), text);
  assert.ok(page.includes("{{body}}")); // slots inside the body are left alone
  assert.equal(mdk.extractSource("<html></html>"), null);
});

test("extract reads md-report exports", () => {
  const page = '<script type="application/json" id="md-report-source">"# old"</script>';
  assert.equal(mdk.extractSource(page), "# old");
});

test("embed media", () => {
  const tmp = tmpDir();
  fs.writeFileSync(path.join(tmp, "a.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const [page, errors] = render('<img src="./a.png" alt="a">\n\n<img src="./none.png" alt="b">\n', tmp);
  assert.ok(page.includes('src="data:image/png;base64,iVBORw=="'));
  assert.deepEqual(
    errors.map(([, m]) => m),
    ["--embed: ./none.png cannot be embedded (file not found)"],
  );
});

test("a table of contents needs four h2", () => {
  assert.ok(!render("## a\n## b\n## c\n")[0].includes('<nav class="toc"'));
  assert.ok(render("## a\n## b\n## c\n## d\n")[0].includes('<nav class="toc"'));
});

test("CRLF files render like LF files", () => {
  const tmp = tmpDir();
  const lf = "---\ndate: 2026-12-16\n---\n\n# T\n\n- [x] done\n";
  fs.writeFileSync(path.join(tmp, "lf.mdk"), lf);
  fs.writeFileSync(path.join(tmp, "crlf.mdk"), lf.replaceAll("\n", "\r\n"));
  assert.equal(mdk.render(path.join(tmp, "crlf.mdk"))[0], mdk.render(path.join(tmp, "lf.mdk"))[0]);
});
