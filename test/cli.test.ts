import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { parse as parseToml } from "smol-toml";
import { main } from "../src/cli.ts";
import { capture } from "./cli-helpers.ts";
import { tmpDir, write } from "./helpers.ts";

const GOOD = "---\ndate: 2026-12-16\n---\n\n# Title\n\nBody\n";
const BAD = "---\ndate: 2026-12-16\n---\n\n# Title\n\n> [!nope] x\n";

let tmp: string;
beforeEach(() => {
  tmp = tmpDir();
  process.env.KURA_CONFIG = path.join(tmp, "user-config.toml"); // never the user's own config
});

const kura = (...args: string[]) => capture(() => main(args));

test("--version", async () => {
  const [code, out] = await kura("--version");
  assert.equal(code, 0);
  assert.match(out, /^kura \d+\.\d+\.\d+\n$/);
});

test("init and check", async () => {
  const notes = path.join(tmp, "notes");
  write(path.join(notes, "a.md"), "# a");
  write(path.join(notes, "b.mdk"), GOOD);
  const config = path.join(tmp, "config.toml");
  assert.equal((await kura("init", notes, "--config", config))[0], 0);
  const roots = parseToml(fs.readFileSync(config, "utf8")).roots as { name: string }[];
  assert.equal(roots[0].name, "notes");
  assert.equal((await kura("init", notes, "--config", config))[0], 2); // will not overwrite
  const [code, out] = await kura("check", "--config", config);
  assert.equal(code, 0);
  assert.ok(out.includes("md 1, mdk 1, html 0"));
});

test("check reports a missing root", async () => {
  const config = write(path.join(tmp, "config.toml"), `[[roots]]\npath = "${path.join(tmp, "none")}"\n`);
  assert.equal((await kura("check", "--config", config))[0], 1);
});

test("no arguments show the help", async () => {
  const [code, out] = await kura();
  assert.equal(code, 0);
  assert.ok(out.startsWith("usage: kura") && out.includes("kura serve"));
});

test("help of a command", async () => {
  const [code, out] = await kura("export", "--help");
  assert.equal(code, 0);
  assert.ok(out.startsWith("usage: kura export") && out.includes("--embed"));
});

test("bad arguments exit with 2", async () => {
  const [code, , err] = await kura("lint");
  assert.equal(code, 2);
  assert.ok(err.includes("usage: kura lint") && err.includes("required: src"));
  assert.equal((await kura("export", "--nope", "x.mdk"))[0], 2);
  assert.equal((await kura("service", "nope"))[0], 2);
});

test("serve without a config explains", async () => {
  const [code, , err] = await kura("serve");
  assert.equal(code, 2);
  assert.ok(err.includes("kura init"));
});

test("serve refuses what is not a folder", async () => {
  const [code, , err] = await kura(path.join(tmp, "none"));
  assert.equal(code, 2);
  assert.ok(err.includes("not a folder"));
});

test("export", async () => {
  const src = write(path.join(tmp, "r.mdk"), GOOD);
  assert.equal((await kura("export", src))[0], 0);
  assert.ok(fs.readFileSync(path.join(tmp, "r.html"), "utf8").includes("<h1>Title</h1>"));
});

test("export refuses violations", async () => {
  const src = write(path.join(tmp, "r.mdk"), BAD);
  const [code, , err] = await kura("export", src);
  assert.equal(code, 1);
  assert.ok(!fs.existsSync(path.join(tmp, "r.html")));
  assert.ok(err.includes(`${src}:7: `));
});

test("lint", async () => {
  const good = write(path.join(tmp, "good.mdk"), GOOD);
  const bad = write(path.join(tmp, "bad.mdk"), BAD);
  assert.equal((await kura("lint", good))[0], 0);
  const [code, , err] = await kura("lint", good, bad);
  assert.equal(code, 1);
  assert.ok(err.includes("There is no callout type"));
});

test("lint a missing file", async () => {
  const [code, , err] = await kura("lint", path.join(tmp, "none.mdk"));
  assert.equal(code, 2);
  assert.ok(err.includes("none.mdk"));
});

test("extract", async () => {
  const src = write(path.join(tmp, "r.mdk"), GOOD);
  await kura("export", src, "-o", path.join(tmp, "out.html"));
  assert.equal((await kura("extract", path.join(tmp, "out.html"), "-o", path.join(tmp, "back.mdk")))[0], 0);
  assert.equal(fs.readFileSync(path.join(tmp, "back.mdk"), "utf8"), GOOD);
  write(path.join(tmp, "plain.html"), "<html></html>");
  assert.equal((await kura("extract", path.join(tmp, "plain.html")))[0], 1);
});
