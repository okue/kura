// Keep kura running in the background on macOS with launchd: started at login, restarted if it stops.
//
// The plist is written fresh on every install, from the Node and the kura running right now and the absolute path of
// the config, so it never points at a folder that has moved since.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "./config.ts";

export const LABEL = "io.github.okue.kura";
export const PLIST = path.join(os.homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
export const LOG = path.join(os.homedir(), "Library", "Logs", "kura.log");

export class ServiceError extends Error {}

function requireMacos(): void {
  if (process.platform !== "darwin") throw new ServiceError("`kura service` uses launchd and only works on macOS");
}

function target(): string {
  return `gui/${process.getuid?.()}/${LABEL}`;
}

/** The real files of this Node and this kura: version managers (fnm, nvm) run Node through links that come and go. */
export function program(): [node: string, cli: string] {
  const here = fileURLToPath(import.meta.url); // src/service.ts, or dist/service.js once built
  const cli = path.join(path.dirname(here), `cli${path.extname(here)}`);
  return [fs.realpathSync(process.execPath), fs.realpathSync(cli)];
}

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function plistValue(v: unknown, indent: string): string {
  if (typeof v === "boolean") return `${indent}<${v}/>`;
  if (typeof v === "number") return `${indent}<integer>${v}</integer>`;
  if (typeof v === "string") return `${indent}<string>${xml(v)}</string>`;
  if (Array.isArray(v)) {
    return `${indent}<array>\n${v.map((x) => plistValue(x, `${indent}\t`)).join("\n")}\n${indent}</array>`;
  }
  const entries = Object.entries(v as Record<string, unknown>).map(
    ([k, x]) => `${indent}\t<key>${xml(k)}</key>\n${plistValue(x, `${indent}\t`)}`,
  );
  return `${indent}<dict>\n${entries.join("\n")}\n${indent}</dict>`;
}

export function plist(config: string, [node, cli] = program()): string {
  const data = {
    Label: LABEL,
    ProgramArguments: [node, cli, "serve", "--config", config],
    EnvironmentVariables: {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: os.homedir(),
      LANG: process.env.LANG || "en_US.UTF-8",
    },
    RunAtLoad: true,
    KeepAlive: true,
    ThrottleInterval: 10,
    ProcessType: "Background",
    StandardOutPath: LOG,
    StandardErrorPath: LOG,
  };
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    `<plist version="1.0">\n${plistValue(data, "")}\n</plist>\n`
  );
}

function launchctl(args: string[], check = true): { code: number; out: string } {
  const r = spawnSync("launchctl", args, { encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (check && r.status !== 0) throw new ServiceError(`launchctl ${args.join(" ")} failed: ${out.trim()}`);
  return { code: r.status ?? 1, out: r.stdout ?? "" };
}

function loaded(): boolean {
  return launchctl(["print", target()], false).code === 0;
}

export function portFree(port: number): Promise<boolean> {
  return new Promise((ok) => {
    const s = net.createServer();
    s.once("error", () => ok(false));
    s.listen(port, "127.0.0.1", () => s.close(() => ok(true)));
  });
}

function responds(port: number): Promise<string> {
  return new Promise((ok) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/", timeout: 3000 }, (res) => {
      res.resume();
      ok(`HTTP ${res.statusCode}`);
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", (e) => ok(`no response (${e.message})`));
  });
}

export async function install(cfg: Config): Promise<string> {
  requireMacos();
  if (cfg.source === null) throw new ServiceError("the service needs a config file");
  const [node, cli] = program();
  if (cli.includes(`${path.sep}_npx${path.sep}`)) {
    throw new ServiceError(
      `kura is running from a temporary copy (${cli}). Install it first: npm install -g kurabako, ` +
        "or npm link in a clone",
    );
  }
  if (!loaded() && !(await portFree(cfg.port))) {
    throw new ServiceError(`port ${cfg.port} is in use by another program (see: lsof -nP -iTCP:${cfg.port})`);
  }
  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.writeFileSync(PLIST, plist(cfg.source, [node, cli]));
  launchctl(["bootout", target()], false);
  launchctl(["bootstrap", `gui/${process.getuid?.()}`, PLIST]);
  await new Promise((r) => setTimeout(r, 1000));
  return `installed ${LABEL}: http://127.0.0.1:${cfg.port}/ (${await responds(cfg.port)})\n  plist: ${PLIST}\n  log:   ${LOG}`;
}

export function uninstall(): string {
  requireMacos();
  launchctl(["bootout", target()], false);
  fs.rmSync(PLIST, { force: true });
  return `uninstalled ${LABEL}`;
}

export function restart(): string {
  requireMacos();
  launchctl(["kickstart", "-k", target()]);
  return `restarted ${LABEL}`;
}

export async function status(cfg: Config): Promise<string> {
  requireMacos();
  const r = launchctl(["print", target()], false);
  if (r.code !== 0) return `${LABEL} is not installed (kura service install)`;
  const keys = ["state =", "pid =", "last exit code ="];
  const lines = r.out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => keys.some((k) => l.startsWith(k)));
  return [...lines, `http://127.0.0.1:${cfg.port}/: ${await responds(cfg.port)}`].join("\n");
}

export function logs(): Promise<number> {
  return new Promise((ok) => {
    const child = spawn("tail", ["-n", "50", "-f", LOG], { stdio: "inherit" });
    child.on("exit", (code) => ok(code ?? 0));
  });
}
