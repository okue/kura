# kurabako — notes for coding agents

kurabako (the `kura` command) gives coding agents a report format with a fixed look (`.mdk`, checked by `kura lint`),
and serves `.mdk`, `.md` and `.html` files from local folders as one browsable tree. Usage: [README.md](README.md).
The project and the npm package are kurabako; the command, the skill and the config folder stay `kura`.

kura is written in TypeScript and runs on Node.js 22.18 or later, which runs the `.ts` files directly; `npm run build`
writes `dist/` for the npm package. kura was first written in Python: where comments mention Python, they name the
behavior that was kept.

## Public repository

This repository is public. Never bring in anything from the maintainer's own notes, folders, work or employer:
names of companies, products, customers or people, internal paths, screenshots, or example wording taken from
them. Use the demo in `examples/demo` and invent neutral examples.

If a git hook stops a commit or a push, remove the text it names. Never bypass hooks (`--no-verify`).

## Do not change

- kura listens on 127.0.0.1 by default and, on loopback, accepts only loopback `Host` headers (`hostOk` in
  `server.ts`). Do not remove or loosen this.
- Never serve files outside a root or hidden files (`Root.find` in `config.ts`). The only exception is a local file
  that an `.md` note links to with `file://` (`/_kura/local`).
- `.html` files are served unchanged. kura adds its bar only to pages it renders itself (`.md`, `.mdk`).
- The look of `.mdk` reports comes from `assets/mdk.html` alone. kura adds only the bar and the error banner
  (`BAR_STYLE` in `render-mdk.ts`). New parts go between `/* parts */` and `/* /parts */` in that template, and into
  `skills/kura/SKILL.md` and `examples/demo/catalog.mdk`.
- The skill lives in `skills/kura` only; the npm package carries it as it is. `kura skill install` always copies it
  with links resolved, so an installed skill holds no links (npm drops links, so the install copies the catalog from
  `examples/demo` itself). It replaces only a folder that is the kura skill (its SKILL.md says `name: kura`) or a
  broken link; anything else needs `--force`. Keep that check.
- Exported reports embed their source as `<script type="application/json" id="kura-source">`. Keep reading the old
  `md-report-source` id too (`SOURCE_TAG` in `mdk.ts`).

## Layout

```
src/
  cli.ts          the kura command
  config.ts       config file, roots, reload
  server.ts       HTTP routing and responses
  build.ts        kura build: the same pages as a static site
  urls.ts         every URL kura writes into a page (kura serve, or a static build under a base path)
  scan.ts         the file list, titles, dates, links
  sections.ts     pages split into sections at h1 to h3 (kura search, kura show)
  search.ts       the pages to search (the cache in ~/.cache/kura/search, or memory under kura serve) and output
  render-md.ts    .md notes → HTML
  mdk.ts          .mdk reports → HTML, and the rules they follow
  markdown.ts     markdown-it plugins: front matter, callouts, spans, task lists, anchors
  render-mdk.ts   .mdk pages inside kura (the bar and the error banner)
  pages.ts        the index page and the asset templates
  service.ts      launchd (macOS)
  skill.ts        kura skill install: the writing guide for Claude Code and Codex
  text.ts         kura's own UI text
  util.ts         escaping, quoting and Unicode classes, as the Python version had them
assets/           templates, CSS, JS and the icon; rank.js matches and ranks sections for the CLI, the server and
                  the browser alike (plain JavaScript, typed by rank.d.ts)
test/             node:test tests
skills/kura/      the .mdk writing guide (an Agent Skill); examples/catalog.mdk in it is a link
examples/         a sample config, the demo folders and the .mdk parts catalog
```

## Performance

kura must stay fast with tens of thousands of files (measured: 10k files, warm requests under 100 ms).

- Never walk a root per request. Use `files(root)` in `scan.ts` (kept until a folder mtime changes) and
  `derived(root, name, fn)` for values computed from the file list.
- Per-file work goes through `cached(kind, path, fn)` (kept until the file's mtime or size changes).
- Parse YAML with `loadYaml` in `scan.ts`.
- `kura search` keeps the sections of every page in a cache file per root. Bump `CACHE_VERSION` in `search.ts`
  whenever `pageSections` returns something different, or old caches keep the old sections.

## Conventions

- Code, comments, docs and commit messages are in English. kura's UI text lives in `text.ts`;
  `.mdk` rule messages are in `MESSAGES` in `mdk.ts`.
- New config keys: update `config.ts`, `examples/config.toml` and the table in README.md.
- Dependencies live in `package.json`; commit `package-lock.json` with them.
- The demo site on GitHub Pages (the `gh-pages` branch) is built from `examples/demo` by
  `.github/workflows/pages.yml` on every push to `main`. Do not build or push it by hand.

## Checks

```bash
npm run typecheck
npm run lint
npm test
node --check assets/index.js
```

After changing the UI (`assets/`), run `node src/cli.ts --config examples/demo/config.toml --port 8781` and look at it
in a browser. Port 8780 is usually taken by the user's own kura. Assets and the config are read on every request;
TypeScript changes need a restart.
