// Install the kura skill (the .mdk writing guide in skills/kura) for coding agents.
//
// Claude Code reads user skills from ~/.claude/skills (or $CLAUDE_CONFIG_DIR/skills). Codex reads them from
// ~/.agents/skills, the folder that agents share. Each install puts the skill in <skills>/kura.
//
// The skill is always copied, links resolved, so it works on its own: examples/catalog.mdk in it is a link to the
// repository's demo and arrives as a file. npm leaves links out of packages, so when the link is missing the catalog
// is copied from examples/demo itself. The copy comes from skills/kura next to src/ (a clone) or dist/ (the npm
// package). Run the install again after editing the skill or upgrading kura.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDir, isFile, lexists, readText, tilde } from "./util.ts";

export const NAME = "kura";
const SKILL_NAME_RE = /^---\n(?:.*\n)*?name:\s*["']?kura["']?\s*\n(?:.*\n)*?---\n/;

/** Where the skill is looked for, in order. Tests point this elsewhere. */
export const SOURCES = [fileURLToPath(new URL("../skills/kura/", import.meta.url)).replace(/\/$/, "")];

/** The parts catalog that skills/kura/examples/catalog.mdk links to. */
export const CATALOG = fileURLToPath(new URL("../examples/demo/catalog.mdk", import.meta.url));

export class SkillError extends Error {}

export class Agent {
  readonly name: string;
  /** The agent's own folder: if it exists, the agent is installed. */
  readonly home: string;
  /** Where the agent reads user skills from. */
  readonly skills: string;

  constructor(name: string, home: string, skills: string) {
    this.name = name;
    this.home = home;
    this.skills = skills;
  }

  get dest(): string {
    return path.join(this.skills, NAME);
  }

  present(): boolean {
    return isDir(this.home) || isDir(this.skills);
  }
}

export function agents(): Record<"claude" | "codex", Agent> {
  const home = process.env.HOME || os.homedir();
  const claude = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
  const codex = process.env.CODEX_HOME || path.join(home, ".codex");
  return {
    claude: new Agent("claude", claude, path.join(claude, "skills")),
    codex: new Agent("codex", codex, path.join(home, ".agents", "skills")),
  };
}

/** The skill folder to copy. */
export function source(): string {
  for (const dir of SOURCES) if (isFile(path.join(dir, "SKILL.md"))) return dir;
  throw new SkillError(`the skill is missing from this installation (looked in ${SOURCES.map(tilde).join(" and ")})`);
}

/** Whether dir holds the kura skill: its SKILL.md says `name: kura`. */
export function isKura(dir: string): boolean {
  try {
    return SKILL_NAME_RE.test(readText(path.join(dir, "SKILL.md")).slice(0, 2000));
  } catch {
    return false;
  }
}

/**
 * Whether kura may remove p: the kura skill (or a link to it), or a broken link (removing a link loses nothing).
 *
 * Earlier versions of kura linked the skill instead of copying it; those links are replaced too.
 */
function replaceable(p: string): boolean {
  return isKura(p) || (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() === true && !fs.existsSync(p));
}

function remove(p: string): void {
  const st = fs.lstatSync(p);
  if (st.isDirectory()) fs.rmSync(p, { recursive: true, force: true });
  else fs.unlinkSync(p);
}

/** The agents named, else every agent installed on this machine. */
function pick(names: string[]): Agent[] {
  const table = agents();
  if (names.length) return names.map((n) => table[n as keyof typeof table]);
  const found = Object.values(table).filter((a) => a.present());
  if (!found.length) {
    throw new SkillError(
      `found neither Claude Code (${tilde(table.claude.home)}) nor Codex (${tilde(table.codex.home)}); ` +
        "name one with --claude or --codex",
    );
  }
  return found;
}

/**
 * Copy the skill into each agent's skill folder and return one line per agent.
 *
 * An earlier kura skill there is replaced. Anything else of the same name is left alone unless force is set.
 * Every destination is checked before anything is written, so a refusal changes nothing.
 */
export function install(names: string[], force = false): string[] {
  const src = source();
  const targets = pick(names);
  for (const a of targets) {
    if (lexists(a.dest) && !(force || replaceable(a.dest))) {
      throw new SkillError(`${tilde(a.dest)} exists and is not the kura skill (--force replaces it)`);
    }
  }
  return targets.map((a) => {
    if (lexists(a.dest)) remove(a.dest);
    fs.mkdirSync(a.skills, { recursive: true });
    // dereference: copy what links point to, so the copy holds no links.
    fs.cpSync(src, a.dest, {
      recursive: true,
      dereference: true,
      filter: (p) => !["__pycache__", ".DS_Store"].includes(path.basename(p)),
    });
    const catalog = path.join(a.dest, "examples", "catalog.mdk");
    if (!lexists(catalog) && isFile(CATALOG)) {
      fs.mkdirSync(path.dirname(catalog), { recursive: true });
      fs.copyFileSync(CATALOG, catalog);
    }
    return `${a.name}: copied ${tilde(src)} to ${tilde(a.dest)}`;
  });
}

/** Remove the kura skill from each agent (default: every agent that has it). Other folders are left alone. */
export function uninstall(names: string[]): string[] {
  const table = agents();
  const targets = names.length ? names.map((n) => table[n as keyof typeof table]) : Object.values(table);
  const lines: string[] = [];
  for (const a of targets) {
    if (!lexists(a.dest)) {
      if (names.length) lines.push(`${a.name}: not installed (${tilde(a.dest)})`);
      continue;
    }
    if (!replaceable(a.dest)) throw new SkillError(`${tilde(a.dest)} is not the kura skill; left it alone`);
    remove(a.dest);
    lines.push(`${a.name}: removed ${tilde(a.dest)}`);
  }
  return lines.length ? lines : ["the kura skill is not installed"];
}
