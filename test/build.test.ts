import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as rank from "../assets/rank.js";
import * as build from "../src/build.ts";
import { main } from "../src/cli.ts";
import { Config, ConfigError, makeRoots } from "../src/config.ts";
import { parseQuery, search, serverDocs } from "../src/search.ts";
import * as urls from "../src/urls.ts";
import { capture } from "./cli-helpers.ts";
import { tmpDir, write } from "./helpers.ts";

const NOTE = `---
type: tip
tags: [hooks]
---

# Hooks

See [[Other]], [the report](../Research/plan.mdk#goal), [the site](https://example.com/a.md),
[the data](../Research/data.csv) and [a local file](file:///etc/hosts).
`;

const REPORT = `---
title: Plan
---

# Plan

## Goal

Back to [the note](../Notes/Hooks.md).
`;

/** A temporary folder holding a vault with notes, a report, an image and a csv. */
function makeVault(): { tmp: string; vault: string } {
  const tmp = tmpDir();
  const vault = path.join(tmp, "vault");
  write(path.join(vault, "Notes", "Hooks.md"), NOTE);
  write(path.join(vault, "Notes", "Other.md"), "# Other\n\nwordinbody\n");
  write(path.join(vault, "Research", "plan.mdk"), REPORT);
  write(path.join(vault, "Research", "chart.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  write(path.join(vault, "Research", "data.csv"), "a,b\n1,2\n");
  return { tmp, vault };
}

function run(vault: string, out: string, base = "/"): build.Result {
  return build.build(new Config(makeRoots([vault])), out, base);
}

const read = (p: string) => fs.readFileSync(p, "utf8");
const hrefs = (page: string) => [...read(page).matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

test("writes pages, sources, folders and assets", () => {
  const { tmp, vault } = makeVault();
  const out = path.join(tmp, "site");
  const result = run(vault, out);
  assert.deepEqual([result.pages, result.files], [3, 5]);
  for (const rel of [
    "index.html",
    ".nojekyll",
    "favicon.svg",
    "_kura/assets/style.css",
    "_kura/assets/index.js",
    "_kura/assets/rank.js",
    "_kura/sections.json",
    "_kura/data.js",
    "vault/index.html",
    "vault/Notes/index.html",
    "vault/Notes/Hooks.md",
    "vault/Notes/Hooks.md.txt",
    "vault/Notes/Hooks.md.html",
    "vault/Research/plan.mdk.txt",
    "vault/Research/plan.mdk.html",
    "vault/Research/chart.png",
    "vault/Research/data.csv",
    "vault/Research/data.csv.txt",
  ]) {
    assert.ok(fs.statSync(path.join(out, rel)).isFile(), rel);
  }
  assert.ok(!fs.existsSync(path.join(out, "_kura/assets/index.html"))); // templates stay home
  assert.ok(!fs.existsSync(path.join(out, "_kura/assets/rank.d.ts")));
  // Every index page loads the one file list instead of carrying a copy.
  const folderIndex = read(path.join(out, "vault/Notes/index.html"));
  assert.equal(folderIndex, read(path.join(out, "index.html")));
  assert.ok(!folderIndex.includes("const DATA") && folderIndex.includes('<script src="/_kura/data.js"></script>'));
  // The sections of every page, for the search that runs in the browser: [level, heading, id, start, end, text]
  const index: { path: string; href: string; sections: [number, string[], string, number, number, string][] }[] =
    JSON.parse(read(path.join(out, "_kura/sections.json")));
  assert.deepEqual(
    new Set(index.map((d) => d.path)),
    new Set(["vault/Notes/Hooks.md", "vault/Notes/Other.md", "vault/Research/plan.mdk"]),
  );
  const hooks = index.find((d) => d.path === "vault/Notes/Hooks.md");
  assert.equal(hooks?.href, "/vault/Notes/Hooks.md.html");
  const other = index.find((d) => d.path === "vault/Notes/Other.md");
  assert.ok(other?.sections.some((s) => s[5].includes("wordinbody")));
});

test("the browser search of a static build finds what the server finds", () => {
  const { tmp, vault } = makeVault();
  const out = path.join(tmp, "site");
  run(vault, out, "/kura/");
  // as index.js reads _kura/sections.json
  type Packed = [number, string[], string, number, number, string];
  const pages = (JSON.parse(read(path.join(out, "_kura/sections.json"))) as (rank.RankPage & { href: string })[]).map(
    (p) => ({
      ...p,
      sections: (p.sections as unknown as Packed[]).map(([level, heading, id, start, end, text]) => ({
        level,
        heading,
        id,
        start,
        end,
        text,
      })),
    }),
  );
  const cfg = new Config(makeRoots([vault]));
  for (const q of ["goal", "wordinbody", "tag:hooks", "-tag:hooks plan", "in:vault/Research"]) {
    const here = rank.search(pages, rank.parseQuery(q)).hits.map((h) => h.page.href + rank.anchor(h.section));
    const server = search(serverDocs(cfg), parseQuery(q)).hits.map(
      (h) => `/kura/${h.page.path}.html${rank.anchor(h.section)}`,
    );
    assert.deepEqual(here, server, q);
    assert.ok(here.length, q);
  }
  assert.ok(rank.search(pages, rank.parseQuery("goal")).hits[0].page.href.endsWith("/vault/Research/plan.mdk.html"));
});

test("links point at the built pages under the base", () => {
  const { tmp, vault } = makeVault();
  const out = path.join(tmp, "site");
  run(vault, out, "kura");
  const note = hrefs(path.join(out, "vault/Notes/Hooks.md.html"));
  assert.ok(note.includes("/kura/_kura/assets/style.css"));
  assert.ok(note.includes("/kura/vault/Notes/Other.md.html")); // [[Other]]
  assert.ok(note.includes("../Research/plan.mdk.html#goal")); // relative link to a report
  assert.ok(note.includes("../Research/data.csv.txt")); // browsers download .csv but show .txt
  assert.ok(read(path.join(out, "_kura/data.js")).includes('"href":"/kura/vault/Research/data.csv.txt"'));
  assert.equal(read(path.join(out, "vault/Research/data.csv.txt")), read(path.join(vault, "Research/data.csv")));
  assert.ok(note.includes("https://example.com/a.md")); // other sites stay as they are
  assert.ok(note.includes("/kura/vault/Notes/Hooks.md.txt")); // Source: a .txt copy, which web servers show as text
  assert.ok(note.includes("/kura/#search"));
  const report = hrefs(path.join(out, "vault/Research/plan.mdk.html"));
  assert.ok(report.includes("/kura/favicon.svg"));
  assert.ok(report.includes("/kura/vault/Research/plan.mdk.txt"));
  assert.equal(read(path.join(out, "vault/Research/plan.mdk.txt")), read(path.join(vault, "Research/plan.mdk")));
  const assets = path.join(out, "_kura/assets");
  assert.ok(read(path.join(assets, "style.css")).includes("url(favicon.svg)"));
  assert.ok(fs.statSync(path.join(assets, "favicon.svg")).isFile());
  assert.ok(report.includes("../Notes/Hooks.md.html") && report.includes("/kura/vault/Research/"));
  const index = read(path.join(out, "index.html"));
  assert.ok(index.includes('const SITE = {"base":"/kura/","static":true}'));
  assert.ok(index.includes('src="/kura/_kura/assets/index.js"'));
});

test("publishes no local paths", () => {
  const { tmp, vault } = makeVault();
  const out = path.join(tmp, "site");
  run(vault, out);
  for (const rel of fs.readdirSync(out, { recursive: true }) as string[]) {
    if (!rel.endsWith(".html")) continue;
    const body = read(path.join(out, rel));
    assert.ok(!body.includes(vault) && !body.includes("/etc/hosts") && !body.includes("_kura/local"), rel);
  }
  const data = read(path.join(out, "_kura/data.js"));
  const roots = JSON.parse(data.slice("const DATA = ".length, -";\n".length)).roots;
  assert.deepEqual(
    roots.map((r: { path: string }) => r.path),
    [""],
  );
  const hooks = roots[0].folders
    .flatMap((f: { pages: { name: string; href: string }[] }) => f.pages)
    .find((p: { name: string }) => p.name === "Hooks.md");
  assert.equal(hooks.href, "/vault/Notes/Hooks.md.html");
});

test("serving is unchanged after a build", () => {
  const { tmp, vault } = makeVault();
  run(vault, path.join(tmp, "site"), "/kura/");
  assert.deepEqual(urls.site(), urls.SERVE);
  assert.equal(urls.url("vault/a.md"), "/vault/a.md");
  assert.equal(urls.rawUrl("vault/a.md"), "/vault/a.md?raw=1");
});

test("a folder with its own index.html keeps it", () => {
  const { tmp, vault } = makeVault();
  write(path.join(vault, "Research", "index.html"), "<h1>mine</h1>");
  const result = run(vault, path.join(tmp, "site"));
  assert.equal(read(path.join(tmp, "site/vault/Research/index.html")), "<h1>mine</h1>");
  assert.ok(result.problems.some((p) => p.includes("vault/Research/index.html")));
});

test("a rebuild replaces an earlier build", () => {
  const { tmp, vault } = makeVault();
  const out = path.join(tmp, "site");
  run(vault, out);
  fs.unlinkSync(path.join(vault, "Notes", "Other.md"));
  run(vault, out);
  assert.ok(!fs.existsSync(path.join(out, "vault/Notes/Other.md.html")));
});

test("refuses folders it could damage", () => {
  const { tmp, vault } = makeVault();
  const cfg = new Config(makeRoots([vault]));
  assert.throws(
    () => build.build(cfg, path.join(vault, "site")),
    (e) => e instanceof ConfigError && /inside the root/.test(e.message),
  );
  assert.throws(
    () => build.build(cfg, tmp),
    (e) => e instanceof ConfigError && /contains the root/.test(e.message),
  );
  const mine = path.join(tmp, "mine");
  write(path.join(mine, "keep.txt"), "x");
  assert.throws(
    () => build.build(cfg, mine),
    (e) => e instanceof ConfigError && /not empty/.test(e.message),
  );
  assert.ok(fs.statSync(path.join(mine, "keep.txt")).isFile());
});

test("static hrefs", () => {
  assert.equal(build.staticHref("b.md"), "b.md.html");
  assert.equal(build.staticHref("../x/b.MDK?raw=1#top"), "../x/b.MDK.html?raw=1#top");
  assert.equal(build.staticHref("#top"), "#top");
  assert.equal(build.staticHref("/abs/b.md"), "/abs/b.md");
  assert.equal(build.staticHref("https://example.com/b.md"), "https://example.com/b.md");
  assert.equal(build.staticHref("mailto:a@example.com"), "mailto:a@example.com");
  assert.equal(build.staticHref("image.png"), "image.png");
});

test("normalize the base", () => {
  assert.deepEqual(["", "/", "kura", "/kura", "/kura/", "a/b"].map(urls.normalizeBase), [
    "/",
    "/",
    "/kura/",
    "/kura/",
    "/kura/",
    "/a/b/",
  ]);
});

test("kura build", async () => {
  const { tmp, vault } = makeVault();
  const out = path.join(tmp, "site");
  const [code, stdout] = await capture(() => main(["build", vault, "-o", out, "--base", "/kura/"]));
  assert.equal(code, 0);
  assert.ok(stdout.includes("3 pages, 5 files, served at /kura/"));
  assert.ok(fs.statSync(path.join(out, "vault/Notes/Hooks.md.html")).isFile());
  assert.equal((await capture(() => main(["build", path.join(tmp, "nope"), "-o", out])))[0], 2);
});
