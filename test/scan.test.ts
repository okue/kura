import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Root } from "../src/config.ts";
import {
  backlinks,
  files,
  linkNames,
  mdHeading,
  nameDate,
  pageInfo,
  plainText,
  splitFrontMatter,
} from "../src/scan.ts";
import { tmpDir, write } from "./helpers.ts";

const rels = (root: Root) => files(root).map(([, rel]) => rel);

for (const [name, date] of [
  ["20261215_report.html", "2026-12-15"],
  ["2026-12-15-note.md", "2026-12-15"],
  ["02b6d751-f60d-4736.html", ""],
  ["20261399_x.html", ""],
]) {
  test(`date from the name ${name}`, () => assert.equal(nameDate(name), date));
}

test("the heading skips code blocks", () => {
  assert.equal(mdHeading("```\n# not this\n```\n\n# This `code` #\n"), "This code");
});

test("front matter", () => {
  const [meta, body] = splitFrontMatter("---\ntags: [a, b]\n---\nbody\n");
  assert.deepEqual(meta, { tags: ["a", "b"] });
  assert.equal(body.trim(), "body");
  assert.deepEqual(splitFrontMatter("---\n: [\n---\nbody\n")[0], {}); // broken YAML is ignored
  assert.deepEqual(splitFrontMatter("no front matter")[0], {});
});

test("page info", () => {
  const tmp = tmpDir();
  const md = write(path.join(tmp, "Note.md"), "---\ntype: tip\ntools: kura\ncreated: 2026-01-02\n---\n# Heading\n");
  const info = pageInfo(md);
  // .md notes are titled by file name, like Obsidian
  assert.deepEqual([info.kind, info.title, info.type, info.date], ["md", "Note", "tip", "2026-01-02"]);
  const mdk = write(path.join(tmp, "20261201_r.mdk"), "---\ndate: 2026-12-09\n---\n\n# Title [x]{.ok}\n");
  assert.deepEqual([pageInfo(mdk).kind, pageInfo(mdk).title, pageInfo(mdk).date], ["mdk", "Title x", "2026-12-01"]);
  const html = write(path.join(tmp, "page.html"), "<html><body><h1>From <b>h1</b></h1></body></html>");
  assert.equal(pageInfo(html).title, "From h1");
});

test("plain text drops Markdown syntax", () => {
  const p = write(
    path.join(tmpDir(), "a.mdk"),
    "---\ndate: 2026-12-16\n---\n# Title\n\n> [!tip] Good\n> **bold** `code`\n\n| a | b |\n|---|:-:|\n| [x]{.ok} | y |\n",
  );
  assert.equal(plainText(p), "Title Good bold code a b x y");
});

test("the listing follows changes", () => {
  const tmp = tmpDir();
  const root = new Root("r", tmp);
  write(path.join(tmp, "a.md"), "a");
  assert.deepEqual(rels(root), ["a.md"]);
  write(path.join(tmp, "sub", "b.md"), "b");
  assert.deepEqual(rels(root), ["a.md", "sub/b.md"]);
  fs.renameSync(path.join(tmp, "sub", "b.md"), path.join(tmp, "sub", "c.md"));
  fs.unlinkSync(path.join(tmp, "a.md"));
  assert.deepEqual(rels(root), ["sub/c.md"]);
});

test("the listing is reused until a folder changes", () => {
  const tmp = tmpDir();
  write(path.join(tmp, "sub", "a.md"), "a");
  const old = Date.now() / 1000 - 60;
  for (const d of [tmp, path.join(tmp, "sub")]) fs.utimesSync(d, old, old);
  const root = new Root("r", tmp);
  const first = files(root);
  assert.equal(files(root), first); // no folder changed: no walk
  write(path.join(tmp, "sub", "b.md"), "b");
  assert.deepEqual(rels(root), ["sub/a.md", "sub/b.md"]);
});

test("folders changed just now are scanned again", () => {
  const tmp = tmpDir();
  write(path.join(tmp, "a.md"), "a");
  const root = new Root("r", tmp);
  assert.notEqual(files(root), files(root));
});

test("link names", () => {
  const p = write(
    path.join(tmpDir(), "n.md"),
    "[[Other note]] [[folder/Deep.md|alias]] [[With heading#h]] ![[img.png]]\n" +
      "[a](./Research/20261215_report.html?x=1#y) [b](<My%20file.md>) <a href='../x/page.htm'>c</a>\n",
  );
  assert.deepEqual(
    linkNames(p),
    new Set(["Other note", "Deep", "With heading", "img.png", "20261215_report.html", "My file.md", "page.htm"]),
  );
});

test("backlinks", () => {
  const tmp = tmpDir();
  write(path.join(tmp, "Target.md"), "# t");
  write(path.join(tmp, "a.md"), "[[Target]]");
  write(path.join(tmp, "b.mdk"), "[t](./Target.md)");
  write(path.join(tmp, "c.md"), "Target is only mentioned");
  write(path.join(tmp, "d.html"), "<a href='Target.md'>t</a>"); // only notes count
  assert.deepEqual(backlinks(new Root("r", tmp), "Target.md"), ["a.md", "b.mdk"]);
});
