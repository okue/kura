# kurabako — notes for coding agents

kurabako (the `kura` command) gives coding agents a report format with a fixed look (`.mdk`, checked by `kura lint`),
and serves `.mdk`, `.md` and `.html` files from local folders as one browsable tree. Usage: [README.md](README.md).
The project is kurabako; the command, the Python package, the skill and the config folder stay `kura`.

## Public repository

This repository is public. Never bring in anything from the maintainer's own notes, folders, work or employer:
names of companies, products, customers or people, internal paths, screenshots, or example wording taken from
them. Use the demo in `examples/demo` and invent neutral examples.

If a git hook stops a commit or a push, remove the text it names. Never bypass hooks (`--no-verify`).

## Do not change

- kura listens on 127.0.0.1 by default and, on loopback, accepts only loopback `Host` headers (`Handler.host_ok`).
  Do not remove or loosen this.
- Never serve files outside a root or hidden files (`Root.find`). The only exception is a local file that an `.md`
  note links to with `file://` (`/_kura/local`).
- `.html` files are served unchanged. kura adds its bar only to pages it renders itself (`.md`, `.mdk`).
- The look of `.mdk` reports comes from `src/kura/assets/mdk.html` alone. kura adds only the bar and the error banner
  (`render_mdk.BAR_STYLE`). New parts go between `/* parts */` and `/* /parts */` in that template, and into
  `skills/kura/SKILL.md` and `examples/demo/catalog.mdk`.
- The skill lives in `skills/kura` only; the wheel carries a copy at `kura/assets/skill` (`force-include` in
  `pyproject.toml`). `kura skill install` always copies it with links resolved, so an installed skill holds no
  links. It replaces only a folder that is the kura skill (its SKILL.md says `name: kura`) or a broken link; anything
  else needs `--force`. Keep that check.
- Exported reports embed their source as `<script type="application/json" id="kura-source">`. Keep reading the old
  `md-report-source` id too (`mdk.SOURCE_TAG`).

## Layout

```
src/kura/
  cli.py          the kura command
  config.py       config file, roots, reload
  server.py       HTTP routing and responses
  build.py        kura build: the same pages as a static site
  urls.py         every URL kura writes into a page (kura serve, or a static build under a base path)
  index.py        the file list, titles, dates, search
  render_md.py    .md notes → HTML
  mdk.py          .mdk reports → HTML, and the rules they follow
  render_mdk.py   .mdk pages inside kura (the bar and the error banner)
  service.py      launchd (macOS)
  skill.py        kura skill install: the writing guide for Claude Code and Codex
  text.py         kura's own UI text
  assets/         templates, CSS, JS and the icon
skills/kura/      the .mdk writing guide (an Agent Skill); examples/catalog.mdk in it is a link
examples/         a sample config, the demo folders and the .mdk parts catalog
```

## Performance

kura must stay fast with tens of thousands of files (measured: 10k files, warm requests under 100 ms).

- Never walk a root per request. Use `index.files(root)` (kept until a folder mtime changes) and
  `index.derived(root, name, fn)` for values computed from the file list.
- Per-file work goes through `index.cached(kind, path, fn)` (kept until the file's mtime or size changes).
- Parse YAML with `index.load_yaml` (libyaml when available).

## Conventions

- Code, comments, docs and commit messages are in English. kura's UI text lives in `text.py`;
  `.mdk` rule messages are in `mdk.MESSAGES`.
- New config keys: update `config.py`, `examples/config.toml` and the table in README.md.
- Dependencies live in `pyproject.toml`; run `uv lock` after changing them.
- The demo site on GitHub Pages (the `gh-pages` branch) is built from `examples/demo` by
  `.github/workflows/pages.yml` on every push to `main`. Do not build or push it by hand.

## Checks

```bash
uv run pytest
uv run ruff check . && uv run ruff format --check .
node --check src/kura/assets/index.js
```

After changing the UI (`src/kura/assets/`), run `uv run kura --config examples/demo/config.toml --port 8781` and look
at it in a browser. Port 8780 is usually taken by the user's own kura. Assets and the config are read on every
request; Python changes need a restart.
