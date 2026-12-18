// Shared test setup: temporary folders and a small site served by a real kura on a free port.

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { Settings } from "../src/config.ts";
import { startServer } from "../src/server.ts";
import { quote } from "../src/util.ts";

const made: string[] = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

/** A new empty folder, removed after the test file. Resolved, as macOS puts /tmp behind a link. */
export function tmpDir(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kura-test-")));
  made.push(d);
  return d;
}

/** Write a file, making its folders. */
export function write(file: string, content: string | Uint8Array): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

export const NOTE = `---
type: tip
tools: [claude-code]
tags: [hooks]
updated: 2026-12-01
---

Summary. [[調査メモ]] and [[missing note]]

\`\`\`mermaid
graph TD; A-->B
\`\`\`
`;

export const REPORT = `---
date: 2026-12-14
---

# Design **summary** <span class="badge ok">done</span>

<div style="color: red">styled</div>
`;

export interface Site {
  port: number;
  tmp: string;
  vault: string;
  outside: string;
  config: string;
  close(): Promise<void>;
}

/** The folders of the server tests: a vault with notes, a report, hidden and ignored files, and a missing root. */
export function makeVault(tmp: string): { vault: string; outside: string; config: string } {
  const vault = path.join(tmp, "vault");
  const outside = path.join(tmp, "outside");
  for (const d of [
    path.join(vault, "Notes"),
    path.join(vault, "Research"),
    path.join(vault, ".git"),
    path.join(vault, "Views"),
    outside,
  ]) {
    fs.mkdirSync(d, { recursive: true });
  }
  write(path.join(outside, "linked.html"), "<p>linked</p>");
  write(path.join(outside, "secret.html"), "<p>secret</p>");
  write(path.join(vault, "Notes", "Hooks basics.md"), NOTE);
  // non-ASCII names must survive URL quoting
  write(
    path.join(vault, "Notes", "調査メモ.md"),
    `# 調査メモ\n\n[[Hooks basics]], [report](../Research/20261215_report.html), [outside](file://${path.join(outside, "linked.html")})\n`,
  );
  write(
    path.join(vault, "Research", "20261215_report.html"),
    "<html><head><title>Report</title><script>var NOTFOUND = 1;</script></head><body>about ZEBRA</body></html>",
  );
  write(path.join(vault, "Research", "20261210_db.sqlite"), Buffer.from("SQLite format 3\0", "latin1"));
  write(path.join(vault, "Research", "design.mdk"), REPORT);
  write(path.join(vault, ".git", "config"), "[core]");
  write(path.join(vault, "Views", "hidden.md"), "# hidden");
  const config = write(
    path.join(tmp, "config.toml"),
    `port = 8780\n\n[[roots]]\nname = "vault"\npath = "${vault}"\nignore = ["Views"]\n\n` +
      `[[roots]]\nname = "gone"\npath = "${path.join(tmp, "nope")}"\n`,
  );
  return { vault, outside, config };
}

export async function startSite(): Promise<Site> {
  const tmp = tmpDir();
  const folders = makeVault(tmp);
  const server = await startServer(new Settings(folders.config), "127.0.0.1", 0);
  return { port: server.port, tmp, ...folders, close: () => server.close() };
}

export interface Response {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** Send the path untouched, so .. and %2e reach the server as written. */
export function get(site: { port: number }, target: string, host?: string, method = "GET"): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: site.port,
        path: target,
        method,
        setHost: false,
        headers: { Host: host ?? `127.0.0.1:${site.port}` },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

export async function text(site: { port: number }, target: string): Promise<[number, string]> {
  const res = await get(site, target);
  return [res.status, res.body.toString("utf8")];
}

export function url(...parts: string[]): string {
  return `/${parts.map((p) => quote(p)).join("/")}`;
}
