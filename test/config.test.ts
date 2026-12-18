import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { parse as parseToml } from "smol-toml";
import { ConfigError, defaultConfigPath, exampleConfig, loadConfig, makeRoots, Root, Settings } from "../src/config.ts";
import { tmpDir, write } from "./helpers.ts";

const config = (dir: string, body: string) => write(path.join(dir, "config.toml"), body);
const isConfigError = (pattern?: RegExp) => (e: unknown) =>
  e instanceof ConfigError && (!pattern || pattern.test(e.message));

test("load", () => {
  const tmp = tmpDir();
  fs.mkdirSync(path.join(tmp, "notes"));
  const cfg = loadConfig(config(tmp, 'port = 9000\n[[roots]]\npath = "notes"\nignore = ["/a/", ""]\n'));
  assert.equal(cfg.port, 9000);
  assert.equal(cfg.roots.length, 1);
  const [root] = cfg.roots;
  // relative to the config file
  assert.deepEqual([root.name, root.path, root.ignore], ["notes", path.join(tmp, "notes"), ["a"]]);
});

test("the old lang key is ignored", () => {
  // kura used to have a Japanese UI (lang = "ja"); configs that still say so keep working.
  assert.equal(loadConfig(config(tmpDir(), 'lang = "ja"\n[[roots]]\npath = "/tmp"\n')).port, 8780);
});

test("defaults", () => {
  assert.equal(loadConfig(config(tmpDir(), '[[roots]]\npath = "/tmp"\n')).port, 8780);
});

for (const body of [
  "port = 8780\n", // no roots
  'port = "8780"\n[[roots]]\npath = "/tmp"\n',
  'port = true\n[[roots]]\npath = "/tmp"\n',
  'port = 8780.5\n[[roots]]\npath = "/tmp"\n',
  'port = 70000\n[[roots]]\npath = "/tmp"\n',
  "roots = [",
]) {
  test(`bad config: ${JSON.stringify(body)}`, () => {
    assert.throws(() => loadConfig(config(tmpDir(), body)), isConfigError());
  });
}

test("a missing config", () => {
  assert.throws(() => loadConfig(path.join(tmpDir(), "none.toml")), isConfigError(/kura init/));
});

for (const items of [
  [{ name: "_kura", path: "/tmp" }],
  [{ name: "a/b", path: "/tmp" }],
  [{ name: ".a", path: "/tmp" }],
  [{ name: "favicon.ico", path: "/tmp" }],
  [
    { name: "a", path: "/tmp" },
    { name: "a", path: "/var" },
  ],
  [{ name: "a" }],
  [{ path: "/tmp", ignore: "x" }],
  "not a list",
]) {
  test(`bad roots: ${JSON.stringify(items)}`, () => {
    assert.throws(() => makeRoots(items), isConfigError());
  });
}

test("names made up from folders get numbers", () => {
  const tmp = tmpDir();
  const roots = makeRoots([path.join(tmp, "a", "notes"), path.join(tmp, "b", "notes")]);
  assert.deepEqual(
    roots.map((r) => r.name),
    ["notes", "notes-2"],
  );
});

test("roots on the command line need no config", () => {
  const tmp = tmpDir();
  fs.mkdirSync(path.join(tmp, "notes"));
  const settings = new Settings(path.join(tmp, "none.toml"), makeRoots([path.join(tmp, "notes")]));
  assert.deepEqual(
    settings.get().roots.map((r) => r.name),
    ["notes"],
  );
  assert.equal(settings.get().port, 8780);
});

test("roots on the command line keep the port of the config", () => {
  const tmp = tmpDir();
  const settings = new Settings(config(tmp, "port = 9000\n"), makeRoots([tmp]));
  assert.deepEqual([settings.get().port, settings.get().roots.length], [9000, 1]);
});

test("the example config is valid TOML", () => {
  const tmp = tmpDir();
  const odd = path.join(tmp, 'with "quotes"');
  const roots = makeRoots([{ name: 'odd "name"', path: odd }]);
  assert.deepEqual(JSON.parse(JSON.stringify(parseToml(exampleConfig(roots)).roots)), [
    { name: 'odd "name"', path: odd },
  ]);
  assert.equal((parseToml(exampleConfig()).roots as { name: string }[])[0].name, "notes");
});

const savedEnv = { KURA_CONFIG: process.env.KURA_CONFIG, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test("the default config path", () => {
  const tmp = tmpDir();
  delete process.env.KURA_CONFIG;
  process.env.XDG_CONFIG_HOME = tmp;
  assert.equal(defaultConfigPath(), path.join(tmp, "kura", "config.toml"));
  process.env.KURA_CONFIG = path.join(tmp, "x.toml");
  assert.equal(defaultConfigPath(), path.join(tmp, "x.toml"));
});

test("Root.find", () => {
  const tmp = tmpDir();
  const dir = path.join(tmp, "root");
  write(path.join(dir, "a", "b.md"), "x");
  write(path.join(tmp, "outside.md"), "x");
  fs.symlinkSync(path.join(tmp, "outside.md"), path.join(dir, "link.md"));
  const root = new Root("r", dir);
  assert.equal(root.find("a/b.md"), path.join(dir, "a", "b.md"));
  assert.equal(root.find("../outside.md"), null);
  assert.equal(root.find("a/.hidden"), null);
  assert.equal(root.find("link.md"), null); // a symlink that points outside the root
});

test("walk lists only files that can be opened", () => {
  const tmp = tmpDir();
  const dir = path.join(tmp, "root");
  write(path.join(dir, "a.md"), "x");
  fs.symlinkSync(path.join(dir, "a.md"), path.join(dir, "inside.md"));
  write(path.join(tmp, "outside2.md"), "x");
  fs.symlinkSync(path.join(tmp, "outside2.md"), path.join(dir, "outside.md"));
  // find refuses outside.md, so walk skips it
  assert.deepEqual(
    new Root("r", dir).walk().map(([, rel]) => rel),
    ["a.md", "inside.md"],
  );
});
