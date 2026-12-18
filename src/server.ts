// The HTTP server: routing, the index page, and serving files from the roots.
//
// URLs:
//     /                    the index of every root
//     /<root>/<dir>/       the index of one folder and everything under it
//     /<root>/note.md      a Markdown note rendered as HTML
//     /<root>/report.mdk   an .mdk report rendered as HTML
//     ?raw=1               the source of a .md or .mdk file
//     /<root>/anything     any other file, as is
//     /_kura/...           kura's own assets and JSON API

import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Config, Settings } from "./config.ts";
import * as pages from "./pages.ts";
import * as renderMd from "./render-md.ts";
import { MdkPages } from "./render-mdk.ts";
import { buildIndex, localLinkTargets } from "./scan.ts";
import * as find from "./search.ts";
import * as urls from "./urls.ts";
import { isDir, isFile, quote, readText, repr, suffix, unquote } from "./util.ts";
import { VERSION } from "./version.ts";

const TEXT = "text/plain; charset=utf-8";
const HTML = "text/html; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);
/** Shown in the browser; everything else that is not text, an image or media is downloaded. */
const INLINE_TYPES = new Set(["application/pdf", "application/json", "application/javascript", "application/xml"]);

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".xml": "application/xml",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".ics": "text/calendar",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".doc": "application/msword",
  ".xls": "application/vnd.ms-excel",
  ".ppt": "application/vnd.ms-powerpoint",
  ".sqlite": "application/vnd.sqlite3",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  // Source code: shown as text rather than downloaded.
  ...Object.fromEntries(
    [
      ".py",
      ".sh",
      ".ts",
      ".mts",
      ".cts",
      ".tsx",
      ".jsx",
      ".cjs",
      ".go",
      ".rs",
      ".rb",
      ".java",
      ".kt",
      ".swift",
      ".c",
      ".h",
      ".sql",
      ".jsonl",
    ].map((e) => [e, "text/plain"]),
  ),
};

export interface KuraServer {
  server: http.Server;
  host: string;
  port: number;
  close(): Promise<void>;
}

/** Listen on host:port (0 picks a free port). */
export function startServer(settings: Settings, host: string, port: number): Promise<KuraServer> {
  const mdkPages = new MdkPages();
  const server = http.createServer((req, res) => {
    const head = req.method === "HEAD";
    try {
      if (req.method !== "GET" && !head) return send(res, head, 501, `Unsupported method (${req.method})`, TEXT);
      if (!hostOk(host, req.headers.host ?? "")) {
        return send(res, head, 403, "Refused: the Host header is not 127.0.0.1 or localhost.", TEXT);
      }
      route(req.url ?? "/", settings.get(), mdkPages, res, head);
    } catch (e) {
      // report any bug as a 500 instead of dropping the connection
      process.stderr.write(`${(e as Error).stack ?? e}\n`);
      if (!res.headersSent) send(res, head, 500, `kura hit an error:\n\n${(e as Error).stack ?? e}`, TEXT);
      else res.destroy();
    }
  });
  server.keepAliveTimeout = 5000;
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, host, () => {
      server.off("error", fail);
      const address = server.address() as AddressInfo;
      ok({
        server,
        host,
        port: address.port,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

/** The host name in a Host header: no port, no brackets around IPv6, lower case. */
function hostName(header: string): string {
  const h = header.slice(header.lastIndexOf("@") + 1);
  const m = h.startsWith("[") ? /^\[([^\]]*)\]/.exec(h) : /^([^:]*)/.exec(h);
  return (m ? m[1] : "").toLowerCase();
}

/**
 * When listening on loopback, accept only loopback Host headers.
 *
 * Otherwise a web page could point its own domain at 127.0.0.1 (DNS rebinding) and read your notes.
 */
function hostOk(listening: string, header: string): boolean {
  if (!LOOPBACK.has(listening)) return true; // listening elsewhere means serving other machines on purpose
  return LOOPBACK.has(hostName(header));
}

function parseQuery(query: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of query.split(/[&;]/)) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = unquote((eq < 0 ? part : part.slice(0, eq)).replaceAll("+", " "));
    const value = eq < 0 ? "" : unquote(part.slice(eq + 1).replaceAll("+", " "));
    out.set(key, [...(out.get(key) ?? []), value]);
  }
  return out;
}

function route(rawUrl: string, cfg: Config, mdkPages: MdkPages, res: http.ServerResponse, head: boolean) {
  const m = /^([^?#]*)(?:\?([^#]*))?/.exec(rawUrl) as RegExpExecArray;
  const urlPath = m[1];
  const query = parseQuery(m[2] ?? "");
  const p = unquote(urlPath);

  if (p === "/favicon.svg" || p === "/favicon.ico") return serveFile(res, head, path.join(pages.ASSETS, "favicon.svg"));
  if (p === "/" || p === "/index.html") return send(res, head, 200, indexPage(cfg), HTML);
  if (p.startsWith("/_kura/")) return routeKura(p.slice("/_kura/".length), query, cfg, res, head);

  const trimmed = p.replace(/^\/+/, "");
  const slash = trimmed.indexOf("/");
  const name = slash < 0 ? trimmed : trimmed.slice(0, slash);
  const root = cfg.root(name);
  if (!root) return notFound(res, head, `no root named ${repr(name)}`);
  if (slash < 0) return redirect(res, root.url());
  const rel = trimmed.slice(slash + 1);
  const target = root.find(rel);
  if (target === null) return notFound(res, head, rel);
  if (isDir(target)) {
    if (!p.endsWith("/")) return redirect(res, `${urlPath}/`);
    return send(res, head, 200, indexPage(cfg), HTML); // index.js shows the folder named by the URL
  }
  if (!isFile(target)) return notFound(res, head, rel);

  const relPath = path.relative(root.path, target).split(path.sep).join("/");
  const ext = suffix(target).toLowerCase();
  if ((ext === ".md" || ext === ".mdk") && query.has("raw")) return send(res, head, 200, readText(target), TEXT);
  if (ext === ".md") return send(res, head, 200, renderMd.page(target, relPath, root, cfg), HTML);
  if (ext === ".mdk") return send(res, head, 200, mdkPages.page(target, relPath, root), HTML);
  return serveFile(res, head, target);
}

function routeKura(sub: string, query: Map<string, string[]>, cfg: Config, res: http.ServerResponse, head: boolean) {
  if (sub === "api/index") return send(res, head, 200, JSON.stringify(buildIndex(cfg)), JSON_TYPE);
  if (sub === "api/search") {
    // ?q= in the syntax of kura search; ?limit= sections (default 50)
    let q: find.Query;
    try {
      q = find.parseQuery(query.get("q")?.[0] ?? "");
    } catch (e) {
      return send(res, head, 400, JSON.stringify({ error: (e as Error).message }), JSON_TYPE);
    }
    const limit = Math.min(Math.max(Number(query.get("limit")?.[0]) || 50, 1), 500);
    const result = find.search(find.isEmpty(q) ? [] : find.serverDocs(cfg), q, limit);
    return send(res, head, 200, JSON.stringify(find.apiResult(result, q)), JSON_TYPE);
  }
  if (sub === "local") {
    const local = query.get("p")?.[0] ?? "";
    if (!localLinkTargets(cfg).has(local) || !isFile(local)) {
      return notFound(res, head, `${local} (only files that a note links to with file:// can be opened)`);
    }
    const ext = suffix(local).toLowerCase();
    if (ext === ".md" || ext === ".mdk") return send(res, head, 200, readText(local), TEXT);
    return serveFile(res, head, local);
  }
  if (sub.startsWith("assets/")) {
    const name = sub.slice("assets/".length);
    const target = path.join(pages.ASSETS, name);
    if (name.includes("/") || name.startsWith(".") || !isFile(target)) return notFound(res, head, sub);
    return serveFile(res, head, target);
  }
  return notFound(res, head, sub);
}

// ------------------------------------------------------------ responses

function serveFile(res: http.ServerResponse, head: boolean, target: string): void {
  const ext = suffix(target).toLowerCase();
  let ctype = TYPES[ext] ?? "application/octet-stream";
  if (urls.TEXT_EXTS.includes(ext)) ctype = "text/plain"; // shown, not downloaded
  const inline = /^(text|image|audio|video)\//.test(ctype) || INLINE_TYPES.has(ctype);
  if (ctype.startsWith("text/") || ["image/svg+xml", "application/javascript", "application/json"].includes(ctype)) {
    ctype += "; charset=utf-8";
  }
  const headers: Record<string, string> = { "Content-Length": String(fs.statSync(target).size) };
  if (!inline) headers["Content-Disposition"] = `attachment; filename*=UTF-8''${quote(path.basename(target))}`; // e.g. sqlite files
  start(res, 200, ctype, headers);
  if (head) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(target);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

function notFound(res: http.ServerResponse, head: boolean, what: string): void {
  send(res, head, 404, `Not found: ${what}`, TEXT);
}

function send(res: http.ServerResponse, head: boolean, status: number, body: string, ctype: string): void {
  const data = Buffer.from(body, "utf8");
  start(res, status, ctype, { "Content-Length": String(data.length) });
  res.end(head ? undefined : data);
}

function start(res: http.ServerResponse, status: number, ctype: string, headers: Record<string, string>): void {
  res.writeHead(status, {
    Server: `kura/${VERSION}`,
    "Content-Type": ctype,
    "Cache-Control": "no-cache", // files change while you read them
    ...headers,
  });
}

function redirect(res: http.ServerResponse, location: string): void {
  res.writeHead(302, { Server: `kura/${VERSION}`, Location: location, "Content-Length": "0" });
  res.end();
}

function indexPage(cfg: Config): string {
  return pages.indexPage(`<script>${pages.indexData(cfg)}</script>`);
}
