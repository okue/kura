// Configuration: which folders (roots) to serve, and on which port.
//
// The config file is TOML, by default at $XDG_CONFIG_HOME/kura/config.toml:
//
//     port = 8780
//
//     [[roots]]
//     name = "notes"          # optional: the URL prefix /notes/ (default: the folder name)
//     path = "~/notes"
//     ignore = ["Templates"]  # optional: folders to leave out, relative to the root

import fs from "node:fs";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import * as urls from "./urls.ts";
import { byCodePoint, expand, expandUser, isMapping, repr, resolve, tilde, within } from "./util.ts";

export const DEFAULT_PORT = 8780;
/** Skipped in every root, in addition to hidden folders such as .git, .venv and .obsidian. */
const SKIP_DIRS = new Set(["node_modules", "__pycache__"]);
/** The first URL segment of these paths belongs to kura itself, so a root cannot be named after them. */
const RESERVED_NAMES = new Set(["_kura", "favicon.ico", "favicon.svg", "index.html"]);

/** The configuration cannot be used as written. */
export class ConfigError extends Error {}

export function defaultConfigPath(): string {
  if (process.env.KURA_CONFIG) return expand(process.env.KURA_CONFIG);
  return path.join(expand(process.env.XDG_CONFIG_HOME || "~/.config"), "kura", "config.toml");
}

function join(a: string, b: string): string {
  return a ? `${a}/${b}` : b;
}

/** A file in a root: its absolute path, and its path relative to the root with / between folders. */
export type FileEntry = [path: string, rel: string];

/** One served folder. Its files are at /<name>/<path relative to the folder>. */
export class Root {
  readonly name: string;
  readonly path: string;
  readonly ignore: readonly string[];

  constructor(name: string, rootPath: string, ignore: readonly string[] = []) {
    this.name = name;
    this.path = rootPath;
    this.ignore = ignore;
  }

  /** Identifies the root in caches: equal roots share them, as they did in Python. */
  get key(): string {
    return [this.name, this.path, ...this.ignore].join("\0");
  }

  url(rel = ""): string {
    return urls.url(`${this.name}/${rel}`);
  }

  ignored(relDir: string): boolean {
    return this.ignore.some((i) => relDir === i || relDir.startsWith(`${i}/`));
  }

  /** (path, path relative to the root) for every file, leaving out hidden and ignored ones. */
  walk(): FileEntry[] {
    return this.scan()[0];
  }

  /**
   * The files, plus the mtime (ns) of every folder visited.
   *
   * Adding, removing or renaming an entry changes its folder's mtime, so the folder mtimes tell whether the list
   * is still current. Each one is read before its folder is listed: a change made while listing then shows up as a
   * changed mtime next time. Symlinked folders are not followed. Order: a folder's files, then its subfolders, each
   * sorted by name.
   */
  scan(): [FileEntry[], Map<string, bigint>] {
    const files: FileEntry[] = [];
    const mtimes = new Map<string, bigint>();
    const stack = [""];
    while (stack.length) {
      const relDir = stack.pop() as string;
      const folder = relDir ? path.join(this.path, relDir) : this.path;
      let entries: fs.Dirent[];
      try {
        mtimes.set(folder, fs.statSync(folder, { bigint: true }).mtimeNs);
        entries = fs.readdirSync(folder, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => byCodePoint(a.name, b.name));
      const subdirs: string[] = [];
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        const rel = join(relDir, e.name);
        const full = path.join(folder, e.name);
        const link = e.isSymbolicLink();
        let dir = e.isDirectory();
        if (link) {
          try {
            dir = fs.statSync(full).isDirectory();
          } catch {
            dir = false;
          }
        }
        if (!dir) {
          // A link to a file outside the root cannot be opened (see find), so do not list it either.
          if (!link || within(resolve(full), this.path)) files.push([full, rel]);
        } else if (!link && !SKIP_DIRS.has(e.name) && !this.ignored(rel)) {
          subdirs.push(rel);
        }
      }
      stack.push(...subdirs.reverse());
    }
    return [files, mtimes];
  }

  /** Map a URL path to a path in the root. null if it leaves the root or touches a hidden file. */
  find(rel: string): string | null {
    const parts = rel.split("/").filter(Boolean);
    if (parts.some((p) => p.startsWith("."))) return null; // refuses both ".." and ".git"
    const target = resolve(path.join(this.path, ...parts)); // also resolves symlinks that point outside
    return within(target, this.path) ? target : null;
  }
}

export class Config {
  readonly roots: readonly Root[];
  readonly port: number;
  /** The file this was read from. */
  readonly source: string | null;

  constructor(roots: readonly Root[] = [], port = DEFAULT_PORT, source: string | null = null) {
    this.roots = roots;
    this.port = port;
    this.source = source;
  }

  root(name: string): Root | undefined {
    return this.roots.find((r) => r.name === name);
  }
}

/**
 * Build roots from config tables ({name, path, ignore}) or plain paths.
 *
 * A missing name becomes the folder name. Relative paths are relative to base (the config file's folder).
 */
export function makeRoots(items: unknown, base?: string): Root[] {
  if (!Array.isArray(items)) throw new ConfigError("roots must be a list");
  const roots: Root[] = [];
  const seen = new Set<string>();
  items.forEach((raw, i) => {
    const item: unknown = typeof raw === "string" ? { path: raw } : raw;
    if (!isMapping(item) || !item.path) throw new ConfigError(`roots[${i}]: path is missing`);
    const rootPath = resolve(path.resolve(base ?? process.cwd(), expandUser(String(item.path))));
    let name = String(item.name || path.basename(rootPath));
    if (!("name" in item)) {
      // only names kura made up get a number when they collide
      const base = name;
      for (let n = 2; seen.has(name); n++) name = `${base}-${n}`;
    }
    if (!name || name.includes("/") || name.startsWith(".") || name.startsWith("_") || RESERVED_NAMES.has(name)) {
      throw new ConfigError(`roots[${i}]: ${repr(name)} cannot be used as a name`);
    }
    if (seen.has(name)) throw new ConfigError(`roots[${i}]: the name ${repr(name)} is used twice`);
    const ignore = item.ignore || [];
    if (!Array.isArray(ignore)) throw new ConfigError(`roots[${i}]: ignore must be a list`);
    seen.add(name);
    const cleaned = ignore.map((x) => String(x).replace(/^\/+|\/+$/g, "")).filter(Boolean);
    roots.push(new Root(name, rootPath, cleaned));
  });
  return roots;
}

export function loadConfig(file: string, needRoots = true): Config {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ConfigError(`${file} does not exist (create it with \`kura init\`)`);
    }
    throw e;
  }
  let data: Record<string, unknown>;
  try {
    data = parseToml(text, { integersAsBigInt: true }) as Record<string, unknown>;
  } catch (e) {
    throw new ConfigError(`${file}: not valid TOML: ${(e as Error).message.split("\n")[0]}`);
  }
  const roots = makeRoots(data.roots ?? [], path.dirname(file));
  if (needRoots && !roots.length) throw new ConfigError(`${file}: no [[roots]]`);
  const port = data.port ?? BigInt(DEFAULT_PORT);
  if (typeof port !== "bigint" || port <= 0n || port >= 65536n) {
    throw new ConfigError(`${file}: port must be an integer from 1 to 65535`);
  }
  return new Config(roots, Number(port), file);
}

const EXAMPLE = `# kura configuration. See https://github.com/okue/kurabako#configuration
port = 8780

# One [[roots]] table per folder to serve.
`;

export function exampleConfig(roots: readonly Root[] = []): string {
  // A JSON string is also a valid TOML basic string, so JSON.stringify does the quoting.
  const table = (name: string, p: string) => `[[roots]]\nname = ${JSON.stringify(name)}\npath = ${JSON.stringify(p)}\n`;
  const body = roots.map((r) => table(r.name, tilde(r.path))).join("\n");
  return EXAMPLE + (body || `${table("notes", "~/notes")}ignore = ["Templates"]\n`);
}

/**
 * The current configuration, read again whenever the file changes.
 *
 * If the file stops parsing, the previous configuration stays in use. Roots given on the command line replace the
 * roots of the file; the port still comes from the file if it exists.
 */
export class Settings {
  readonly path: string;
  readonly roots: readonly Root[];
  private mtime: number | null;
  private current: Config;

  constructor(file: string, roots: readonly Root[] = []) {
    this.path = file;
    this.roots = roots;
    this.mtime = this.readMtime();
    this.current = this.load(); // throws ConfigError if unusable at startup
  }

  private readMtime(): number | null {
    try {
      return fs.statSync(this.path).mtimeMs;
    } catch {
      return null;
    }
  }

  private load(): Config {
    if (!this.roots.length) return loadConfig(this.path);
    const base = fs.existsSync(this.path) ? loadConfig(this.path, false) : new Config();
    return new Config(this.roots, base.port, base.source);
  }

  get(): Config {
    const mtime = this.readMtime();
    if (mtime === null || mtime === this.mtime) return this.current;
    this.mtime = mtime;
    try {
      this.current = this.load();
      process.stderr.write(`kura: reloaded ${this.path}\n`);
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      process.stderr.write(`kura: keeping the previous config: ${e.message}\n`);
    }
    return this.current;
  }
}
