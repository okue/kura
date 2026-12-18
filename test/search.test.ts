import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { anchor } from "../assets/rank.js";
import { main } from "../src/cli.ts";
import { Config, makeRoots } from "../src/config.ts";
import { renderText } from "../src/mdk.ts";
import { cacheDir, loadDocs, PER_PAGE, parseQuery, search } from "../src/search.ts";
import { htmlSections, pageSections } from "../src/sections.ts";
import { tilde } from "../src/util.ts";
import { capture } from "./cli-helpers.ts";
import { tmpDir, write } from "./helpers.ts";

const REPORT = `---
date: 2026-12-12
---

# Cache options

Intro about caching.

## 1. Options

Redis keeps the cache between deploys.

## 2. Risks

### Cold start

The first requests miss the cache.

#### Detail

Still part of cold start.
`;

const NOTE = `---
tags: [hooks, tools/cli]
type: tip
---

# Hook notes

Call useHook from the component.

## Setup

全文検索の設定を書く。
`;

const PAGE = `<!doctype html>
<html><head><title>Search engines compared</title>
<style>h2 { color: red }</style></head>
<body>
<h1>Search engines compared</h1>
<p>Intro text.</p>
<script>var hidden = "needle";</script>
<h2 id="ranking">Ranking</h2>
<p>BM25 weighs
terms.</p>
<table><tr><td>A</td><td>B</td></tr></table>
<h3>Details</h3>
<p>More.</p>
</body></html>
`;

let tmp: string;
let vault: string;
beforeEach(() => {
  tmp = tmpDir();
  process.env.XDG_CACHE_HOME = path.join(tmp, "cache"); // never the user's own cache
  process.env.KURA_CONFIG = path.join(tmp, "user-config.toml");
  vault = path.join(tmp, "vault");
  write(path.join(vault, "reports", "20261212_cache.mdk"), REPORT);
  write(path.join(vault, "notes", "Hook notes.md"), NOTE);
  write(path.join(vault, "research", "engines.html"), PAGE);
});

const docs = () => loadDocs(new Config(makeRoots([vault])));
const find = (q: string, limit = 10) => search(docs(), parseQuery(q), limit);
const found = (q: string) => find(q).hits.map((h) => `${h.page.rel}:${h.section.start}`);

// ---------------------------------------------------------------- sections

test("an .mdk report splits at h1 to h3, with the ids of the rendered page", () => {
  const file = path.join(vault, "reports", "20261212_cache.mdk");
  const doc = pageSections(file);
  assert.equal(doc.title, "Cache options");
  const rows = doc.sections.map((s) => [s.start, s.end, s.heading.join(" › "), s.id]);
  assert.deepEqual(rows, [
    [5, 8, "", ""], // the title: the top of the page
    [9, 12, "1. Options", "1-options"],
    [13, 14, "2. Risks", "2-risks"],
    [15, 21, "2. Risks › Cold start", "cold-start"],
  ]);
  assert.equal(doc.sections[0].text, "Intro about caching.");
  assert.match(doc.sections[3].text, /Detail Still part of cold start/); // h4 stays in its h3
  const [html] = renderText(REPORT);
  for (const s of doc.sections.slice(1)) assert.ok(html.includes(`id="${s.id}"`), s.id);
});

test("a note's lines count its front matter, and an h1 that repeats the name is left out", () => {
  const doc = pageSections(path.join(vault, "notes", "Hook notes.md"));
  assert.deepEqual(doc.tags, ["hooks", "tools/cli"]);
  assert.deepEqual(
    doc.sections.map((s) => [s.start, s.heading, s.id]),
    [
      [6, [], "hook-notes"],
      [10, ["Setup"], "setup"],
    ],
  );
  const lines = fs.readFileSync(path.join(vault, "notes", "Hook notes.md"), "utf8").split("\n");
  assert.equal(lines[9], "## Setup");
});

test("HTML splits at its headings, without scripts and styles", () => {
  const sections = htmlSections(PAGE, "Search engines compared");
  assert.deepEqual(
    sections.map((s) => [s.start, s.heading, s.id]),
    [
      [5, [], ""],
      [8, ["Ranking"], "ranking"],
      [12, ["Ranking", "Details"], ""],
    ],
  );
  assert.equal(sections[0].text, "Intro text.");
  assert.equal(sections[1].text, "BM25 weighs terms. A B");
  assert.equal(sections[1].pretty, "BM25 weighs terms.\n| A | B");
  assert.ok(!sections.some((s) => s.text.includes("needle") || s.text.includes("color")));
});

// ---------------------------------------------------------------- the query

test("query syntax", () => {
  const q = parseQuery(
    'Cache "cold START" -redis tag:#Hooks -tag:old type:tip in:/vault/notes after:2026-12 before:2027',
  );
  assert.deepEqual(q.terms, ["cache", "cold start"]);
  assert.deepEqual(q.not, ["redis"]);
  assert.deepEqual(q.tags, ["hooks"]);
  assert.deepEqual(q.notTags, ["old"]);
  assert.deepEqual(q.types, ["tip"]);
  assert.deepEqual(q.within, ["vault/notes"]);
  assert.equal(q.after, "2026-12");
  assert.equal(q.before, "2027");
  assert.throws(() => parseQuery("after:yesterday"), /wants a date/);
});

// ---------------------------------------------------------------- matching and ranking

test("every word must match, in the section or its page", () => {
  assert.deepEqual(found("redis deploys"), ["reports/20261212_cache.mdk:9"]);
  assert.deepEqual(found("redis nowhere"), []);
  // "cache" is in the title: the Cold start section matches "cache cold" through it
  assert.ok(found("cold options").includes("reports/20261212_cache.mdk:15"));
});

test("English words match words they start; Japanese matches anywhere", () => {
  assert.deepEqual(found("deplo"), ["reports/20261212_cache.mdk:9"]);
  assert.deepEqual(found("eploys"), []);
  assert.deepEqual(found("hook component"), ["notes/Hook notes.md:6"]); // useHook: a camelCase word
  assert.deepEqual(found("検索"), ["notes/Hook notes.md:10"]);
  assert.deepEqual(found("ＢＭ２５"), ["research/engines.html:8"]); // full-width letters, as NFKC writes them
});

test("a phrase, an excluded word and the filters", () => {
  assert.deepEqual(found('"first requests"'), ["reports/20261212_cache.mdk:15"]);
  assert.deepEqual(found('"requests first"'), []);
  assert.ok(!found("cache -redis").includes("reports/20261212_cache.mdk:9"));
  assert.deepEqual(found("tag:hooks"), ["notes/Hook notes.md:6"]);
  assert.deepEqual(found("tag:tools"), ["notes/Hook notes.md:6"]); // nested tags, as in Obsidian
  assert.deepEqual(found("type:tip setup"), ["notes/Hook notes.md:10"]);
  // a subsection carries the heading above it
  assert.deepEqual(found("in:vault/research ranking"), ["research/engines.html:8", "research/engines.html:12"]);
  assert.deepEqual(found("in:research ranking"), found("in:vault/research ranking")); // a folder of any root
  assert.deepEqual(found("in:notes ranking"), []);
  assert.deepEqual(found("-in:research ranking"), []);
  assert.deepEqual(found("after:2026-12-12 cache"), found("cache"));
  assert.deepEqual(found("before:2026-12-12 cache"), []);
});

test("headings and titles count more than the body; a title-only match lists its page once", () => {
  write(path.join(vault, "b.md"), "# Other\n\nRanking appears in the body here, once.\n");
  assert.equal(found("ranking")[0], "research/engines.html:8");
  const hits = find("compared").hits.filter((h) => h.page.rel === "research/engines.html");
  assert.equal(hits.length, 1); // three sections match through the title alone
});

test("one page fills at most PER_PAGE results", () => {
  const parts = Array.from({ length: 6 }, (_, i) => `## Part ${i}\n\nwidget ${i}\n`).join("\n");
  write(path.join(vault, "long.md"), parts);
  const result = find("widget");
  assert.equal(result.hits.length, PER_PAGE);
  assert.equal(result.sections, 6);
  assert.ok(result.capped);
});

// ---------------------------------------------------------------- the cache

test("pages are cached on disk and read again when they change", () => {
  assert.deepEqual(found("redis"), ["reports/20261212_cache.mdk:9"]);
  const [file] = fs.readdirSync(cacheDir());
  assert.match(file, /^[0-9a-f]{16}\.json$/);
  const cached = JSON.parse(fs.readFileSync(path.join(cacheDir(), file), "utf8"));
  assert.ok("reports/20261212_cache.mdk" in cached.files);

  const report = path.join(vault, "reports", "20261212_cache.mdk");
  fs.writeFileSync(report, REPORT.replace("Redis", "Memcached"));
  fs.utimesSync(report, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(found("redis"), []);
  assert.deepEqual(found("memcached"), ["reports/20261212_cache.mdk:9"]);
  fs.rmSync(report);
  assert.deepEqual(found("memcached"), []);
  const after = JSON.parse(fs.readFileSync(path.join(cacheDir(), file), "utf8"));
  assert.ok(!("reports/20261212_cache.mdk" in after.files));
});

// ---------------------------------------------------------------- the commands

const kura = (...args: string[]) => capture(() => main(args));

function config(): string {
  return write(path.join(tmp, "config.toml"), `[[roots]]\nname = "v"\npath = "${vault}"\n`);
}

test("kura search prints two lines a section and how to read one", async () => {
  const [code, out] = await kura("search", "cold", "start", "--config", config());
  assert.equal(code, 0);
  assert.equal(
    out,
    "v/reports/20261212_cache.mdk:15-21  Cache options › 2. Risks › Cold start\n" +
      "  2026-12-12 · The first requests miss the cache. Detail Still part of cold start.\n" +
      "1 of 1 section in 1 page. Read one: kura show PATH:LINES\n",
  );
});

test("kura search --json, --limit and nothing found", async () => {
  const [code, out] = await kura("search", "cache", "--json", "-n", "1", "--config", config());
  assert.equal(code, 0);
  const data = JSON.parse(out);
  assert.equal(data.results.length, 1);
  assert.equal(data.results[0].file, path.join(vault, "reports", "20261212_cache.mdk"));
  assert.match(data.results[0].url, /^http:\/\/127\.0\.0\.1:8780\/v\/reports\/20261212_cache\.mdk#/);
  const [none, , err] = await kura("search", "zzzz", "--config", config());
  assert.equal(none, 1);
  assert.match(err, /no sections match: zzzz/);
  assert.equal((await kura("search", "x", "-n", "0", "--config", config()))[0], 2);
  assert.equal((await kura("search", "-redis", "--config", config()))[0], 2); // nothing to look for
});

test("kura search --root names the files from here", async () => {
  const cwd = process.cwd();
  process.chdir(tmp);
  try {
    const [code, out] = await kura("search", "redis", "--root", "vault");
    assert.equal(code, 0);
    assert.ok(out.startsWith("./vault/reports/20261212_cache.mdk:9-12  "));
    const [shown, text] = await kura("show", "./vault/reports/20261212_cache.mdk:9-12");
    assert.equal(shown, 0);
    assert.equal(text, "## 1. Options\n\nRedis keeps the cache between deploys.\n\n");
    // a folder outside this one is named in full (or from ~), so the path works from anywhere
    process.chdir(path.join(tmp, "vault", "reports"));
    const [, outside] = await kura("search", "redis", "--root", path.join(tmp, "vault"));
    const where = `${tilde(path.join(tmp, "vault"))}/reports/20261212_cache.mdk:9-12`;
    assert.ok(outside.startsWith(`${where}  `), outside);
    assert.equal((await kura("show", where))[0], 0);
  } finally {
    process.chdir(cwd);
  }
});

test("kura show: an outline, the section around a line, HTML as text", async () => {
  const cfg = config();
  const [code, outline] = await kura("show", "v/reports/20261212_cache.mdk", "--outline", "--config", cfg);
  assert.equal(code, 0);
  assert.equal(
    outline,
    "Cache options · mdk · 2026-12-12 · 21 lines\n" +
      "5-8        Cache options  (20 chars)\n" +
      "9-12       1. Options  (38 chars)\n" +
      "13-14      2. Risks\n" +
      "15-21        Cold start  (67 chars)\n",
  );
  const [, section] = await kura("show", "v/reports/20261212_cache.mdk:17", "--config", cfg);
  assert.ok(section.startsWith("### Cold start\n"));
  assert.ok(section.includes("Still part of cold start."));
  const [, html] = await kura("show", "v/research/engines.html:8-11", "--config", cfg);
  assert.equal(html, "## Ranking\nBM25 weighs terms.\n| A | B\n");
  const [whole] = await kura("show", path.join(vault, "notes", "Hook notes.md"), "--config", cfg);
  assert.equal(whole, 0);
  const [missing, , err] = await kura("show", "v/nope.md", "--config", cfg);
  assert.equal(missing, 2);
  assert.match(err, /no such file: v\/nope\.md/);
  assert.equal((await kura("show", "v/notes/Hook notes.md:9-3", "--config", cfg))[0], 2);
});

test("a result links to its heading: by id, or by the heading's text", () => {
  const section = { level: 2, heading: ["Plan", "Costs, risks & more"], id: "", start: 1, end: 2, text: "x" };
  assert.equal(anchor({ ...section, id: "costs-risks" }), "#costs-risks");
  assert.equal(anchor({ ...section, id: "コスト" }), "#%E3%82%B3%E3%82%B9%E3%83%88");
  // a text fragment: browsers scroll to the first place the text appears
  assert.equal(anchor(section), "#:~:text=Costs%2C%20risks%20%26%20more");
  assert.equal(anchor({ ...section, heading: ["a-b"] }), "#:~:text=a%2Db");
  assert.equal(anchor({ ...section, heading: [] }), "");
});
