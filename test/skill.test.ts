import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { main } from "../src/cli.ts";
import * as skill from "../src/skill.ts";
import { tilde } from "../src/util.ts";
import { capture } from "./cli-helpers.ts";
import { tmpDir, write } from "./helpers.ts";

const REPO_SKILL = path.resolve(import.meta.dirname, "../skills/kura");
const CATALOG = path.resolve(import.meta.dirname, "../examples/demo/catalog.mdk");
const ENV_KEYS = ["HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME"];
const SAVED = { env: ENV_KEYS.map((k) => process.env[k]), sources: [...skill.SOURCES] };

/** An empty home folder: no Claude Code, no Codex. */
let home: string;
beforeEach(() => {
  home = tmpDir();
  process.env.HOME = home;
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
});
afterEach(() => {
  // Put back each variable: replacing process.env itself would cut it off from the real environment.
  ENV_KEYS.forEach((k, i) => {
    const v = SAVED.env[i];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
  skill.SOURCES.splice(0, skill.SOURCES.length, ...SAVED.sources);
});

const throwsSkill = (pattern: RegExp) => (e: unknown) => e instanceof skill.SkillError && pattern.test(e.message);

/** No links anywhere in the folder, the folder included. */
function noLinks(folder: string): boolean {
  if (fs.lstatSync(folder).isSymbolicLink()) return false;
  return (fs.readdirSync(folder, { recursive: true }) as string[]).every(
    (rel) => !fs.lstatSync(path.join(folder, rel)).isSymbolicLink(),
  );
}

test("refuses when no agent is found", () => {
  assert.throws(() => skill.install([]), throwsSkill(/--claude or --codex/));
});

test("copies into the agents found", () => {
  fs.mkdirSync(path.join(home, ".claude"));
  const lines = skill.install([]);
  const dest = path.join(home, ".claude", "skills", "kura");
  assert.deepEqual(lines, [`claude: copied ${tilde(REPO_SKILL)} to ~/.claude/skills/kura`]);
  assert.ok(!fs.existsSync(path.join(home, ".agents"))); // Codex is not installed here
  // The catalog is a link in the repository; the skill gets the file itself.
  assert.ok(noLinks(dest));
  assert.deepEqual(fs.readFileSync(path.join(dest, "examples", "catalog.mdk")), fs.readFileSync(CATALOG));
});

test("Codex reads the shared agents folder", async () => {
  assert.equal((await capture(() => main(["skill", "install", "--codex"])))[0], 0);
  assert.ok(fs.statSync(path.join(home, ".agents", "skills", "kura", "SKILL.md")).isFile());
});

test("honors CLAUDE_CONFIG_DIR", () => {
  process.env.CLAUDE_CONFIG_DIR = path.join(home, "cc");
  skill.install(["claude"]);
  assert.ok(fs.statSync(path.join(home, "cc", "skills", "kura", "SKILL.md")).isFile());
});

test("installing again replaces the copy", () => {
  skill.install(["claude"]);
  const dest = path.join(home, ".claude", "skills", "kura");
  fs.appendFileSync(path.join(dest, "SKILL.md"), "\nold copy\n");
  write(path.join(dest, "stale.txt"), "x");
  skill.install(["claude"]); // an earlier kura skill is replaced without --force
  assert.ok(!fs.readFileSync(path.join(dest, "SKILL.md"), "utf8").includes("old copy"));
  assert.ok(!fs.existsSync(path.join(dest, "stale.txt")));
});

test("replaces a link left by an earlier kura", () => {
  const dest = path.join(home, ".claude", "skills", "kura");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.symlinkSync(REPO_SKILL, dest, "dir");
  skill.install(["claude"]);
  assert.ok(noLinks(dest));
  assert.ok(fs.statSync(path.join(REPO_SKILL, "SKILL.md")).isFile()); // removing the link kept the skill itself
});

test("replaces a broken link", () => {
  const dest = path.join(home, ".claude", "skills", "kura");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.symlinkSync(path.join(home, "moved-away"), dest);
  skill.install(["claude"]);
  assert.ok(noLinks(dest) && fs.statSync(path.join(dest, "SKILL.md")).isFile());
});

test("installs the packaged copy outside a checkout", () => {
  const packaged = path.join(tmpDir(), "node_modules", "kurabako", "skills", "kura");
  write(path.join(packaged, "SKILL.md"), "---\nname: kura\ndescription: x\n---\n");
  skill.SOURCES.splice(0, skill.SOURCES.length, path.join(home, "no-checkout"), packaged);
  assert.deepEqual(skill.install(["codex"]), [`codex: copied ${tilde(packaged)} to ~/.agents/skills/kura`]);
  assert.ok(fs.statSync(path.join(home, ".agents", "skills", "kura", "SKILL.md")).isFile());
});

test("the npm package, which holds no links, still gets the catalog", () => {
  const packaged = path.join(tmpDir(), "kurabako", "skills", "kura");
  write(path.join(packaged, "SKILL.md"), "---\nname: kura\ndescription: x\n---\n");
  skill.SOURCES.splice(0, skill.SOURCES.length, packaged);
  skill.install(["claude"]);
  const copied = path.join(home, ".claude", "skills", "kura", "examples", "catalog.mdk");
  assert.deepEqual(fs.readFileSync(copied), fs.readFileSync(CATALOG));
});

test("leaves other folders alone unless forced", () => {
  fs.mkdirSync(path.join(home, ".claude"));
  const other = path.join(home, ".agents", "skills", "kura");
  write(path.join(other, "SKILL.md"), "---\nname: something-else\n---\n");
  assert.throws(() => skill.install(["claude", "codex"]), throwsSkill(/not the kura skill/));
  assert.ok(!fs.existsSync(path.join(home, ".claude", "skills"))); // a refusal changes nothing
  assert.throws(() => skill.uninstall(["codex"]), throwsSkill(/left it alone/));
  skill.install(["claude", "codex"], true);
  assert.ok(skill.isKura(other));
});

test("uninstall", async () => {
  skill.install(["claude", "codex"]);
  const [code, out] = await capture(() => main(["skill", "uninstall"]));
  assert.equal(code, 0);
  assert.deepEqual(out.trimEnd().split("\n"), [
    "claude: removed ~/.claude/skills/kura",
    "codex: removed ~/.agents/skills/kura",
  ]);
  assert.ok(fs.statSync(path.join(REPO_SKILL, "SKILL.md")).isFile());
  assert.deepEqual(skill.uninstall([]), ["the kura skill is not installed"]);
  assert.deepEqual(skill.uninstall(["codex"]), ["codex: not installed (~/.agents/skills/kura)"]);
});

test("the skill links to the demo catalog", () => {
  const link = path.join(REPO_SKILL, "examples", "catalog.mdk");
  assert.ok(fs.statSync(CATALOG).isFile());
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.realpathSync(link), fs.realpathSync(CATALOG));
});

test("the shipped skill is named kura", () => {
  assert.ok(skill.isKura(REPO_SKILL));
});
