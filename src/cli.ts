#!/usr/bin/env node
// The `kura` command.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as build from "./build.ts";
import { Config, ConfigError, defaultConfigPath, exampleConfig, loadConfig, makeRoots, Settings } from "./config.ts";
import * as mdk from "./mdk.ts";
import { pageKind, warm } from "./scan.ts";
import { startServer } from "./server.ts";
import * as service from "./service.ts";
import * as skill from "./skill.ts";
import { normalizeBase } from "./urls.ts";
import { isDir, readTextStrict, tilde, UserError, writeText } from "./util.ts";
import { VERSION } from "./version.ts";

/** Where the command writes. Tests swap these to read what it printed. */
export const io = {
  out: (s: string) => void process.stdout.write(s),
  err: (s: string) => void process.stderr.write(s),
};
const say = (s: string) => io.out(`${s}\n`);
const warn = (s: string) => io.err(`${s}\n`);

const DESCRIPTION = `kura serves the notes in your folders — Markdown (.md), reports (.mdk) and HTML — on
http://127.0.0.1:8780/, one folder tree for all of them.

  kura serve                  serve the roots in the config file
  kura serve ~/notes ~/work   serve these folders (or just: kura ~/notes ~/work)
  kura init ~/notes ~/work    write a config file with these folders
`;

interface Option {
  type: "string" | "boolean";
  short?: string;
  help: string;
  meta?: string;
}

interface Positional {
  name: string;
  /** "1" exactly one, "?" optional, "*" any number, "+" at least one. */
  nargs: "1" | "?" | "*" | "+";
  help: string;
  choices?: string[];
}

type Args = { [key: string]: string | boolean | string[] | undefined };

interface Command {
  help: string;
  description?: string;
  positionals: Positional[];
  options: Record<string, Option>;
  run: (args: Args) => Promise<number> | number;
}

const CONFIG: Option = {
  type: "string",
  help: "config file (default: $KURA_CONFIG or the user config folder)",
  meta: "CONFIG",
};

const COMMANDS: Record<string, Command> = {
  serve: {
    help: "serve the roots (kura ROOT... is short for kura serve ROOT...)",
    positionals: [{ name: "roots", nargs: "*", help: "folders to serve instead of the roots in the config" }],
    options: {
      config: CONFIG,
      host: { type: "string", help: "address to listen on (default: 127.0.0.1, this machine only)", meta: "HOST" },
      port: { type: "string", help: "port (default: port in the config, else 8780)", meta: "PORT" },
      open: { type: "boolean", help: "open the index in a browser" },
    },
    run: cmdServe,
  },
  build: {
    help: "write the roots as a static site (GitHub Pages)",
    description:
      "Write the pages kura serve shows as static files, for GitHub Pages or any web server. " +
      "Everything in the roots is published: build only what may be public.",
    positionals: [{ name: "roots", nargs: "*", help: "folders to build instead of the roots in the config" }],
    options: {
      out: { type: "string", short: "o", help: "output folder (default: ./site)", meta: "OUT" },
      base: {
        type: "string",
        help: "URL path the site is served at, e.g. /<repo>/ for a GitHub Pages project site",
        meta: "BASE",
      },
      config: CONFIG,
    },
    run: cmdBuild,
  },
  check: {
    help: "check the config and count the files in each root",
    positionals: [],
    options: { config: CONFIG },
    run: cmdCheck,
  },
  init: {
    help: "write a config file",
    positionals: [{ name: "roots", nargs: "*", help: "folders to put in it" }],
    options: { config: CONFIG, force: { type: "boolean", help: "overwrite an existing config file" } },
    run: cmdInit,
  },
  export: {
    help: "write an .mdk report as one self-contained HTML file",
    positionals: [{ name: "src", nargs: "1", help: "the .mdk file" }],
    options: {
      out: { type: "string", short: "o", help: "output file (default: next to src, with .html)", meta: "OUT" },
      embed: { type: "boolean", help: "put relative images and audio inside the HTML" },
      open: { type: "boolean", help: "open the result in a browser" },
    },
    run: cmdExport,
  },
  lint: {
    help: "check .mdk reports without writing anything",
    positionals: [{ name: "src", nargs: "+", help: ".mdk files" }],
    options: {},
    run: cmdLint,
  },
  extract: {
    help: "recover the .mdk source embedded in an exported report",
    positionals: [{ name: "src", nargs: "1", help: "an HTML file written by kura export" }],
    options: { out: { type: "string", short: "o", help: "output file (default: standard output)", meta: "OUT" } },
    run: cmdExtract,
  },
  service: {
    help: "keep kura running in the background (macOS launchd)",
    positionals: [
      { name: "action", nargs: "1", help: "", choices: ["install", "uninstall", "restart", "status", "logs"] },
    ],
    options: { config: CONFIG },
    run: cmdService,
  },
  skill: {
    help: "install the .mdk writing guide as a skill for Claude Code or Codex",
    description:
      "Copy the kura skill into ~/.claude/skills (Claude Code) and ~/.agents/skills (Codex). " +
      "With neither --claude nor --codex: every one of them found on this machine. " +
      "Run it again after editing the skill or upgrading kura.",
    positionals: [{ name: "action", nargs: "1", help: "", choices: ["install", "uninstall"] }],
    options: {
      claude: { type: "boolean", help: "Claude Code only" },
      codex: { type: "boolean", help: "Codex only" },
      force: { type: "boolean", help: "replace a folder named kura that is not the kura skill" },
    },
    run: cmdSkill,
  },
};

// ---------------------------------------------------------------- help and parsing

function usage(name: string, cmd: Command): string {
  const opts = Object.entries(cmd.options).map(([long, o]) => {
    const flag = o.short ? `-${o.short}` : `--${long}`;
    return o.type === "boolean" ? `[${flag}]` : `[${flag} ${o.meta}]`;
  });
  const pos = cmd.positionals.map((p) => {
    const label = p.choices ? `{${p.choices.join(",")}}` : p.name;
    return { "1": label, "?": `[${label}]`, "*": `[${label} ...]`, "+": `${label} [${label} ...]` }[p.nargs];
  });
  return `usage: kura ${name} [-h] ${[...opts, ...pos].join(" ")}`.replace(/ +$/, "");
}

function commandHelp(name: string, cmd: Command): string {
  const rows: [string, string][] = cmd.positionals.map((p) => [
    p.choices ? `{${p.choices.join(",")}}` : p.name,
    p.help,
  ]);
  const opts: [string, string][] = [["-h, --help", "show this help message and exit"]];
  for (const [long, o] of Object.entries(cmd.options)) {
    const flags = `${o.short ? `-${o.short}, ` : ""}--${long}${o.type === "string" ? ` ${o.meta}` : ""}`;
    opts.push([flags, o.help]);
  }
  const table = (r: [string, string][]) => r.map(([a, b]) => `  ${a.padEnd(22)}${b}`).join("\n");
  return [
    usage(name, cmd),
    "",
    ...(cmd.description ? [cmd.description, ""] : [cmd.help, ""]),
    ...(rows.length ? ["positional arguments:", table(rows), ""] : []),
    "options:",
    table(opts),
    "",
  ].join("\n");
}

function globalHelp(): string {
  const names = Object.keys(COMMANDS);
  const rows = names.map((n) => `    ${n.padEnd(10)}${COMMANDS[n].help}`).join("\n");
  return [
    "usage: kura [-h] [--version] COMMAND ...",
    "",
    DESCRIPTION,
    "positional arguments:",
    "  COMMAND",
    rows,
    "",
    "options:",
    "  -h, --help  show this help message and exit",
    "  --version   show program's version number and exit",
    "",
  ].join("\n");
}

class UsageError extends Error {}

function parse(cmd: Command, argv: string[]): Args | "help" {
  const options: Record<string, { type: "string" | "boolean"; short?: string }> = {
    help: { type: "boolean", short: "h" },
  };
  for (const [long, o] of Object.entries(cmd.options))
    options[long] = o.short ? { type: o.type, short: o.short } : { type: o.type };
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError((e as Error).message.replace(/^.*?: /, ""));
  }
  if (parsed.values.help) return "help";
  const args: Args = { ...(parsed.values as Args) };
  const rest = [...parsed.positionals];
  for (const p of cmd.positionals) {
    if (p.nargs === "1" || p.nargs === "+") {
      if (!rest.length) throw new UsageError(`the following arguments are required: ${p.name}`);
    }
    const take = p.nargs === "1" || p.nargs === "?" ? rest.splice(0, 1) : rest.splice(0);
    for (const v of take) {
      if (p.choices && !p.choices.includes(v)) {
        throw new UsageError(`argument ${p.name}: invalid choice: '${v}' (choose from ${p.choices.join(", ")})`);
      }
    }
    args[p.name] = p.nargs === "1" || p.nargs === "?" ? take[0] : take;
  }
  if (rest.length) throw new UsageError(`unrecognized arguments: ${rest.join(" ")}`);
  return args;
}

const STRERROR: Record<string, string> = {
  ENOENT: "No such file or directory",
  EISDIR: "Is a directory",
  EACCES: "Permission denied",
  EPERM: "Operation not permitted",
  ENOTDIR: "Not a directory",
};

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let args = [...argv];
  if (!args.length) {
    io.out(globalHelp());
    return 0;
  }
  // Anything that is not a command is for `serve`: `kura ~/notes` means `kura serve ~/notes`.
  if (!(args[0] in COMMANDS) && !["-h", "--help", "--version"].includes(args[0])) args = ["serve", ...args];
  if (args[0] === "-h" || args[0] === "--help") {
    io.out(globalHelp());
    return 0;
  }
  if (args[0] === "--version") {
    say(`kura ${VERSION}`);
    return 0;
  }
  const name = args[0];
  const cmd = COMMANDS[name];
  try {
    const parsed = parse(cmd, args.slice(1));
    if (parsed === "help") {
      io.out(commandHelp(name, cmd));
      return 0;
    }
    return await cmd.run(parsed);
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`${usage(name, cmd)}\nkura ${name}: error: ${e.message}\n`);
      return 2;
    }
    if (e instanceof ConfigError || e instanceof service.ServiceError || e instanceof skill.SkillError) {
      warn(`kura: ${e.message}`);
      return 2;
    }
    if (e instanceof UserError) {
      warn(`kura: ${e.message}`);
      return 2;
    }
    const err = e as NodeJS.ErrnoException;
    if (err.code && err.code in STRERROR) {
      warn(`kura: ${STRERROR[err.code]}: ${err.path ?? ""}`);
      return 2;
    }
    throw e;
  }
}

function openInBrowser(target: string): void {
  const [bin, ...rest] =
    process.platform === "darwin" ? ["open"] : process.platform === "win32" ? ["cmd", "/c", "start", ""] : ["xdg-open"];
  spawn(bin, [...rest, target], { detached: true, stdio: "ignore" })
    .on("error", () => {})
    .unref();
}

// ---------------------------------------------------------------- serving

/** Roots for the folders named on the command line (none if none are named). */
function folderRoots(folders: string[]) {
  const notDirs = folders.filter((r) => !isDir(r));
  if (notDirs.length) throw new ConfigError(`not a folder: ${notDirs.join(", ")}`);
  return makeRoots(folders);
}

function configPath(args: Args): string {
  return args.config ? path.resolve(String(args.config)) : defaultConfigPath();
}

async function cmdServe(args: Args): Promise<number> {
  const file = configPath(args);
  const roots = folderRoots(args.roots as string[]);
  if (!roots.length && !fs.existsSync(file)) {
    warn(
      `kura: no config file at ${tilde(file)}.\n` +
        "  Serve folders directly:  kura serve ~/notes ~/reports\n" +
        "  Or write a config:       kura init ~/notes ~/reports",
    );
    return 2;
  }
  const settings = new Settings(file, roots);
  const cfg = settings.get();
  const host = String(args.host ?? "127.0.0.1");
  const port = args.port !== undefined ? Number(args.port) : cfg.port;
  if (!Number.isInteger(port)) throw new UserError(`argument --port: invalid int value: '${args.port}'`);
  let server: Awaited<ReturnType<typeof startServer>>;
  try {
    server = await startServer(settings, host, port);
  } catch (e) {
    warn(`kura: cannot listen on ${host}:${port}: ${(e as Error).message}`);
    return 1;
  }
  const shown = host.includes(":") ? `[${host}]` : host;
  const url = `http://${shown}:${port}/`;
  say(`kura ${VERSION}: serving on ${url}`);
  for (const r of cfg.roots) say(`  ${r.name.padEnd(16)} ${r.path}${isDir(r.path) ? "" : "  (not found)"}`);
  // Read every file once in the background, so the first index and search do not wait for it.
  void warm(cfg).catch(() => {});
  if (args.open) openInBrowser(url);
  await new Promise<void>((done) => {
    process.once("SIGINT", () => done());
    process.once("SIGTERM", () => done());
  });
  warn("\nkura: stopped");
  await server.close();
  return 0;
}

function cmdBuild(args: Args): number {
  const roots = folderRoots(args.roots as string[]);
  const cfg = roots.length ? new Config(roots) : loadConfig(configPath(args));
  const out = String(args.out ?? "site");
  const base = normalizeBase(String(args.base ?? "/"));
  const result = build.build(cfg, out, base);
  for (const problem of result.problems) warn(`! ${problem}`);
  say(`✓ ${out}: ${result.pages} pages, ${result.files} files, served at ${base}`);
  return 0;
}

/** Print the config and file counts. Exits with 1 if a root is missing. */
function cmdCheck(args: Args): number {
  const cfg = loadConfig(configPath(args));
  say(`config  ${cfg.source}`);
  say(`url     http://127.0.0.1:${cfg.port}/`);
  let ok = true;
  for (const r of cfg.roots) {
    if (isDir(r.path)) {
      const n: Record<string, number> = { md: 0, mdk: 0, html: 0 };
      for (const [p] of r.walk()) {
        const kind = pageKind(p);
        if (kind) n[kind] += 1;
      }
      say(`  ✓ ${r.name.padEnd(16)} ${tilde(r.path)}  (md ${n.md}, mdk ${n.mdk}, html ${n.html})`);
    } else {
      ok = false;
      say(`  ✗ ${r.name.padEnd(16)} ${tilde(r.path)}  not found`);
    }
  }
  return ok ? 0 : 1;
}

function cmdInit(args: Args): number {
  const file = configPath(args);
  if (fs.existsSync(file) && !args.force) throw new ConfigError(`${file} already exists (--force overwrites it)`);
  const folders = args.roots as string[];
  const roots = folders.length ? makeRoots(folders) : [];
  writeText(file, exampleConfig(roots));
  say(`wrote ${file}`);
  return 0;
}

async function cmdService(args: Args): Promise<number> {
  const action = String(args.action);
  if (action === "logs") return service.logs();
  if (action === "uninstall") say(service.uninstall());
  else if (action === "restart") say(service.restart());
  else {
    const cfg = loadConfig(path.resolve(configPath(args)));
    say(action === "install" ? await service.install(cfg) : await service.status(cfg));
  }
  return 0;
}

function cmdSkill(args: Args): number {
  const names = ["claude", "codex"].filter((n) => args[n]);
  const lines = args.action === "install" ? skill.install(names, Boolean(args.force)) : skill.uninstall(names);
  say(lines.join("\n"));
  return 0;
}

// ---------------------------------------------------------------- .mdk reports

function printErrors(src: string, report: mdk.Report): void {
  for (const [line, message] of report.errors) warn(`${src}:${line || "?"}: ${message}`);
}

function withHtmlSuffix(src: string): string {
  const ext = path.extname(src);
  return `${ext && ext !== src ? src.slice(0, -ext.length) : src}.html`;
}

function cmdExport(args: Args): number {
  const src = String(args.src);
  const out = args.out ? String(args.out) : withHtmlSuffix(src);
  const [page, report] = mdk.render(src, args.embed ? path.dirname(path.resolve(out)) : null);
  if (report.errors.length) {
    printErrors(src, report);
    warn(`✗ ${report.errors.length} problem(s). Fix them and run again (nothing was written)`);
    return 1;
  }
  fs.writeFileSync(out, page, "utf8");
  say(`✓ ${out}`);
  if (args.open) openInBrowser(pathToFileURL(path.resolve(out)).href);
  return 0;
}

function cmdLint(args: Args): number {
  let failed = 0;
  for (const src of args.src as string[]) {
    const [, report] = mdk.render(src);
    if (report.errors.length) {
      failed += 1;
      printErrors(src, report);
    } else {
      say(`✓ ${src}`);
    }
  }
  return failed ? 1 : 0;
}

function cmdExtract(args: Args): number {
  const src = String(args.src);
  const text = mdk.extractSource(readTextStrict(src));
  if (text === null) {
    warn(`✗ ${src} has no embedded source (it was not written by kura export)`);
    return 1;
  }
  if (args.out) {
    fs.writeFileSync(String(args.out), text, "utf8");
    say(`✓ ${args.out}`);
  } else {
    io.out(text);
  }
  return 0;
}

// Run when started as a program (also through the link npm puts on PATH), not when imported by tests.
const entry = process.argv[1] ? fs.realpathSync(process.argv[1]) : "";
if (entry === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(`${(e as Error).stack ?? e}\n`);
      process.exitCode = 1;
    },
  );
}
