import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { quote } from "../src/util.ts";
import { get, type Site, startSite, text, url, write } from "./helpers.ts";

/** A test with its own freshly served site. */
function siteTest(name: string, fn: (site: Site) => Promise<void>): void {
  test(name, async () => {
    const site = await startSite();
    try {
      await fn(site);
    } finally {
      await site.close();
    }
  });
}

async function json(site: Site, target: string) {
  return JSON.parse((await text(site, target))[1]);
}

/** Move the config's mtime ahead, so the server reads it again however fast the test runs. */
function touchLater(file: string): void {
  const st = fs.statSync(file);
  fs.utimesSync(file, st.atime, new Date(st.mtimeMs + 5000));
}

// ---------------------------------------------------------------- index

siteTest("the index groups files by folder", async (site) => {
  const [vault, gone] = (await json(site, "/_kura/api/index")).roots;
  assert.deepEqual(
    vault.folders.map((f: { dir: string }) => f.dir),
    ["Notes", "Research"],
  ); // no .git, no ignored Views
  const research = vault.folders[1];
  assert.deepEqual(
    research.pages.map((p: Record<string, string>) => [p.name, p.kind, p.title, p.date]),
    [
      ["20261215_report.html", "html", "Report", "2026-12-15"],
      ["design.mdk", "mdk", "Design summary done", "2026-12-14"],
    ],
  );
  assert.deepEqual(
    research.others.map((o: { name: string }) => o.name),
    ["20261210_db.sqlite"],
  );
  const hooks = vault.folders[0].pages.find((p: { name: string }) => p.name === "Hooks basics.md");
  assert.deepEqual([hooks.type, hooks.tags, hooks.date], ["tip", ["hooks"], "2026-12-01"]);
  assert.equal(gone.missing, true);
});

siteTest("index page and folder URLs", async (site) => {
  const [status, body] = await text(site, "/");
  assert.equal(status, 200);
  assert.ok(body.includes("const DATA = ") && body.includes("const TEXT = ") && body.includes('lang="en"'));
  assert.equal((await text(site, "/vault/Notes/"))[0], 200);
  let res = await get(site, "/vault/Notes");
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, "/vault/Notes/");
  res = await get(site, "/vault");
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, "/vault/");
});

// ---------------------------------------------------------------- the three formats

siteTest("an .md page", async (site) => {
  const [status, body] = await text(site, url("vault", "Notes", "Hooks basics.md"));
  assert.equal(status, 200);
  assert.ok(body.includes(`href="${url("vault", "Notes", "調査メモ.md")}"`)); // [[調査メモ]] is found by file name
  assert.ok(body.includes('class="wikilink missing"'));
  assert.ok(body.includes('<pre class="mermaid">') && body.includes("mermaid.esm.min.mjs"));
  assert.ok(body.includes('class="badge type-tip" href="/vault/?type=tip"'));
  assert.ok(body.includes("<dt>tools</dt><dd>claude-code</dd>")); // not a filter: shown like any other key
  assert.ok(body.includes("Linked from") && body.includes("調査メモ"));
});

siteTest(".md pages rewrite file:// links", async (site) => {
  const [, body] = await text(site, url("vault", "Notes", "調査メモ.md"));
  assert.ok(body.includes(`/_kura/local?p=${quote(path.join(site.outside, "linked.html"))}`));
});

siteTest("raw source", async (site) => {
  let res = await get(site, `${url("vault", "Notes", "Hooks basics.md")}?raw=1`);
  assert.equal(res.status, 200);
  assert.ok(String(res.headers["content-type"]).startsWith("text/plain"));
  assert.ok(res.body.toString().startsWith("---"));
  res = await get(site, `${url("vault", "Research", "design.mdk")}?raw=1`);
  assert.equal(res.status, 200);
  assert.ok(res.body.toString().includes("color: red"));
});

siteTest("an .mdk page shows its errors but still renders", async (site) => {
  const [status, body] = await text(site, url("vault", "Research", "design.mdk"));
  assert.equal(status, 200);
  assert.ok(body.includes('<meta name="generator" content="kura">') && body.includes("<title>Design summary</title>"));
  assert.ok(body.includes('<div id="kura-bar">') && body.includes('<div id="kura-errors">'));
  assert.ok(
    body.includes("This report breaks 1 rule.") && body.includes("line 7") && body.includes("style is not allowed"),
  );
  assert.ok(body.indexOf('<div id="kura-bar">') < body.indexOf("<h1"));
});

siteTest("HTML and other files are served as they are", async (site) => {
  let res = await get(site, url("vault", "Research", "20261215_report.html"));
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "text/html; charset=utf-8");
  assert.deepEqual(res.body, fs.readFileSync(path.join(site.vault, "Research", "20261215_report.html")));
  res = await get(site, url("vault", "Research", "20261210_db.sqlite"));
  assert.equal(res.status, 200);
  assert.ok(String(res.headers["content-disposition"]).startsWith("attachment"));
});

siteTest("text files that browsers download come as plain text", async (site) => {
  for (const name of ["data.csv", "config.toml"]) {
    write(path.join(site.vault, "Research", name), "a = 1\n");
    const res = await get(site, url("vault", "Research", name));
    assert.equal(res.status, 200, name);
    assert.equal(res.headers["content-type"], "text/plain; charset=utf-8", name);
    assert.equal(res.headers["content-disposition"], undefined);
    assert.equal(res.body.toString(), "a = 1\n");
  }
});

siteTest("source code comes as plain text", async (site) => {
  for (const name of ["tool.py", "app.ts", "mod.mts"]) {
    write(path.join(site.vault, "Research", name), "x = 1\n");
    const res = await get(site, url("vault", "Research", name));
    assert.equal(res.headers["content-type"], "text/plain; charset=utf-8", name);
    assert.equal(res.headers["content-disposition"], undefined);
  }
});

siteTest("HEAD has no body", async (site) => {
  const res = await get(site, url("vault", "Research", "20261215_report.html"), undefined, "HEAD");
  assert.equal(res.status, 200);
  assert.ok(Number(res.headers["content-length"]) > 0);
  assert.equal(res.body.length, 0);
});

siteTest("assets and the favicon", async (site) => {
  assert.ok(String((await get(site, "/favicon.ico")).headers["content-type"]).startsWith("image/svg+xml"));
  assert.equal((await get(site, "/_kura/assets/index.js")).status, 200);
});

siteTest("other methods are refused", async (site) => {
  assert.equal((await get(site, "/", undefined, "POST")).status, 501);
});

// ---------------------------------------------------------------- what is never served

for (const target of [
  "/vault/../outside/secret.html",
  "/vault/%2e%2e/outside/secret.html",
  "/vault/Notes/../../outside/secret.html",
  "/vault/.git/config",
  "/vault/Views/hidden.md/../../.git/config",
  "/_kura/assets/../package.json",
  "/_kura/assets/%2e%2e%2fpackage.json",
  "/_kura/assets/%2e%2e%2f..%2fpackage.json",
  "/nope/x.md",
]) {
  siteTest(`refuses ${target}`, async (site) => {
    assert.equal((await get(site, target)).status, 404);
  });
}

siteTest("refuses a foreign Host (DNS rebinding)", async (site) => {
  assert.equal((await get(site, "/", "evil.example")).status, 403);
  assert.equal((await get(site, "/", `localhost:${site.port}`)).status, 200);
});

siteTest("/_kura/local serves only linked files", async (site) => {
  assert.equal((await get(site, `/_kura/local?p=${quote(path.join(site.outside, "linked.html"))}`)).status, 200);
  assert.equal((await get(site, `/_kura/local?p=${quote(path.join(site.outside, "secret.html"))}`)).status, 404);
});

// ---------------------------------------------------------------- search and reload

siteTest("search finds sections in the body but not in scripts", async (site) => {
  const found = await json(site, "/_kura/api/search?q=zebra");
  assert.deepEqual(
    found.results.map((r: { path: string }) => r.path),
    ["vault/Research/20261215_report.html"],
  );
  assert.deepEqual(found.terms, ["zebra"]);
  assert.deepEqual((await json(site, "/_kura/api/search?q=notfound")).results, []);
  assert.deepEqual((await json(site, "/_kura/api/search?q=")).results, []);
  assert.equal((await get(site, "/_kura/api/search?q=after:soon")).status, 400);
});

siteTest("search links to the section, and takes filters and a limit", async (site) => {
  write(
    path.join(site.vault, "Notes", "long.md"),
    "# Long\n\n## First part\n\nwidget one\n\n## Second part\n\nwidget two\n",
  );
  const found = await json(site, "/_kura/api/search?q=widget%20second");
  assert.equal(found.results[0].href, "/vault/Notes/long.md#second-part");
  assert.deepEqual(found.results[0].heading, ["Second part"]);
  assert.equal((await json(site, "/_kura/api/search?q=widget&limit=1")).results.length, 1);
  assert.deepEqual((await json(site, "/_kura/api/search?q=widget%20in:vault/Research")).results, []);
});

siteTest("search snippets never cut a character in half", async (site) => {
  write(path.join(site.vault, "Notes", "emoji.md"), `${"📮".repeat(60)} needle ${"📮".repeat(120)}`);
  const [result] = (await json(site, "/_kura/api/search?q=needle")).results;
  assert.equal(result.snippet, `…${"📮".repeat(19)} needle ${"📮".repeat(53)}…`);
});

siteTest("the config is read again when it changes", async (site) => {
  const more = path.join(site.tmp, "more");
  write(path.join(more, "a.md"), "# a");
  fs.appendFileSync(site.config, `\n[[roots]]\nname = "more"\npath = "${more}"\n`);
  touchLater(site.config);
  assert.deepEqual(
    (await json(site, "/_kura/api/index")).roots.map((r: { name: string }) => r.name),
    ["vault", "gone", "more"],
  );
});

siteTest("a broken config keeps the previous one", async (site) => {
  fs.writeFileSync(site.config, "roots = [");
  touchLater(site.config);
  assert.deepEqual(
    (await json(site, "/_kura/api/index")).roots.map((r: { name: string }) => r.name),
    ["vault", "gone"],
  );
});

siteTest(".md callouts", async (site) => {
  write(path.join(site.vault, "Notes", "Callouts.md"), "> [!tip]\n> Plain tip\n\n> [!warning]- Folded\n> Hidden\n");
  const [, body] = await text(site, url("vault", "Notes", "Callouts.md"));
  assert.ok(body.includes('<div class="callout ok">') && !body.includes("[!tip]"));
  assert.ok(
    body.includes('<details class="callout warn">') && body.includes('<summary class="callout-title">Folded</summary>'),
  );
});
