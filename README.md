# kurabako

**kurabako** gives your coding agent a report format with a fixed look, `.mdk`, and gives you one place to read
everything it wrote. The command is `kura` (蔵, a traditional Japanese storehouse; *hako*, 箱, is a box).

![An .mdk report: a callout, a table with colored cells and a mermaid diagram](docs/report.png)

- **Reports that look the same every time.** `.mdk` is Markdown with a few parts for reports: callouts, colored table
  cells, badges, cards and mermaid. The agent never writes CSS, so the look does not drift and the source stays short.
- **The agent checks its own work.** `kura lint` prints `file:line: message` for anything that breaks the rules, and
  the agent fixes it.
- **Read them where they are.** Put the reports in a folder kura serves and read them at `http://127.0.0.1:8780/`,
  next to your Markdown notes and the HTML your agents wrote before. `kura export` makes one self-contained HTML file
  to hand over.
- **Find them again, in a few lines.** `kura search` lists the matching sections as `PATH:LINES  Title › Heading`,
  and `kura show PATH:LINES` prints just that section, so an agent reuses earlier work without reading whole files.

Try it without installing: [a sample report](https://okue.github.io/kurabako/reports/2026-12/20261212_cache-comparison.mdk.html),
[every part](https://okue.github.io/kurabako/demo/catalog.mdk.html) and [the whole demo](https://okue.github.io/kurabako/).

## Quick start

kura needs [Node.js](https://nodejs.org/) 22.18 or later. It is not on npm yet, so install it from a clone
(switching Node versions with fnm or nvm? See [Install](#install)):

```bash
git clone https://github.com/okue/kurabako && cd kurabako
npm install && npm link            # builds kura and puts it on your PATH
kura skill install                 # teach Claude Code and Codex to write .mdk and use kura search
```

Then ask your agent to "write the report as .mdk", and read it:

```bash
kura serve ~/work/reports --open   # serve this folder right away
```

## Writing reports: `.mdk`

`.mdk` ("markdown kura") is GitHub-flavored Markdown with a few extensions for reports — Obsidian callouts, colored
table cells (`[text]{.bad}`), badges, cards, numbered pins, mermaid with named colors — and **a fixed look**:
authors never write CSS, and anything that would change the look is an error.

```bash
kura lint report.mdk                          # check the rules
kura export report.mdk --open                 # one self-contained HTML file to hand over
kura export report.mdk --embed                # ... with relative images and audio inside it
kura extract report.html -o report.mdk        # the .mdk is embedded in the export, so you can get it back
```

Inside kura, `.mdk` files render on request with a bar on top; rule violations show as a banner instead of failing.

Every part is shown in [`examples/demo/catalog.mdk`](examples/demo/catalog.mdk), and the writing guide
is [`skills/kura/SKILL.md`](skills/kura/SKILL.md). That guide is also an agent skill: `kura skill install` copies it,
catalog included, into `~/.claude/skills/kura` (Claude Code, or `$CLAUDE_CONFIG_DIR/skills`) and
`~/.agents/skills/kura` (Codex). Then ask the agent to "write the report as .mdk". `--claude` or `--codex` picks one
agent. Run `kura skill install` again after upgrading kura (or editing `skills/kura`); `kura skill uninstall` removes
it.

> [!NOTE]
> GitHub does not render `.mdk` files as Markdown; it shows the source. The syntax degrades gracefully, though:
> tables, lists, code and mermaid read fine, while `[text]{.ok}` spans and kura's callout colors do not.

## Finding them again: `kura search`

```console
$ kura search cache cold start
demo/reports/2026-12/20261212_cache-comparison.mdk:32-38  Cache options for the API › 3. Risks › Cold start
  2026-12-12 · The first requests after a deploy miss the cache.
1 of 1 section in 1 page. Read one: kura show PATH:LINES

$ kura show demo/reports/2026-12/20261212_cache-comparison.mdk --outline
Cache options for the API · mdk · 2026-12-12 · 44 lines
6-10       Cache options for the API  (91 chars)
11-18      1. Options  (167 chars)
19-26      2. How B fits  (87 chars)
27-31      3. Risks
32-38        Cold start  (49 chars)
39-44        Stale data  (42 chars)

$ kura show demo/reports/2026-12/20261212_cache-comparison.mdk:32-38   # just that section
```

Paths are `ROOT/path` for the roots in the config (here a root named `demo`).

- **Sections, not files.** Pages are split at their h1 to h3 headings; each hit is two lines, about 3 KB for ten.
  `kura show` prints the outline of a page or the lines of one section (HTML pages as text).
- **Every word must match**, in the section or in its page's title, tags and path. Japanese and other text without
  spaces matches anywhere; an English word matches the words it starts (`cach` finds `cache`). Full-width and
  half-width letters match alike.
- **Ranked** with BM25: the title, headings, tags and path count more than the body. At most three sections of one
  page are listed.
- **Filters**: `"a phrase"`, `-word`, `tag:x`, `type:x`, `in:folder` (or `in:root/folder`), `after:2026-12-01`, `before:2026-12-01`.
- `--json` for programs, `-n N` for more results, `--root DIR` to search a folder that is not in the config.
  Pages are read once and kept in `~/.cache/kura/search`; later searches read only the files that changed.

## Reading them: `kura serve`

kura is a small local server. Point it at the folders where your agents write reports, your Obsidian vault, the HTML
a coding agent wrote last week — and browse all of them in one folder tree.

![The kura index: a folder tree on the left, files with tags and filters on the right](docs/index.png)

- **One tree for many folders.** Each folder ("root") gets a section; subfolders nest under it.
- **Three formats.** `.mdk` reports get their fixed look, `.md` notes are rendered (front matter, `[[wikilinks]]`,
  callouts, mermaid, footnotes, backlinks), and `.html` files are served as they are.
- **Search that jumps to the section.** Type in the search box and the matching sections are listed best first, with
  the words marked; a click opens the page at that heading. `/` or ⌘K goes to the box, ↑ ↓ choose and Enter opens.
  The box takes the same words and filters as `kura search`, and a static build (`kura build`) searches the same way
  in the browser.
- **Filters.** Buttons for the `type` and `tags` front matter keys. Select multiple tags to match all of them. Use
  Back to undo the last filter change.
- **Nothing to build.** Pages render on request, so a saved file shows up on reload. The config reloads by itself too.

To keep a list of folders, write a config file and run `kura serve` with no folders:

```bash
kura init ~/notes ~/work/reports           # writes ~/.config/kura/config.toml
kura check                                 # shows what kura found in each folder
kura serve                                 # serves http://127.0.0.1:8780/
```

On macOS, `kura service install` keeps kura running in the background (launchd): it starts at login and restarts if
it stops. `kura service status | restart | logs | uninstall` manage it.

`kura build` writes the same pages as a static site, for GitHub Pages or any web server. Everything in the roots is
published, so build only what may be public.

### Configuration

`~/.config/kura/config.toml` (or `$XDG_CONFIG_HOME/kura/config.toml`, or the file in `$KURA_CONFIG`, or `--config`):

```toml
port = 8780   # http://127.0.0.1:8780/

[[roots]]
name = "notes"                      # the URL is /notes/... (default: the folder name)
path = "~/notes"                    # relative paths are relative to this file
ignore = ["Templates", "Archive"]   # folders to leave out, relative to path

[[roots]]
path = "~/work/reports"
```

| Key | Default | Meaning |
| --- | --- | --- |
| `port` | `8780` | The port to listen on. `--port` overrides it |
| `roots[].path` | (required) | A folder to serve |
| `roots[].name` | folder name | The first part of the URL. No `/`, and no leading `.` or `_` |
| `roots[].ignore` | `[]` | Subfolders to leave out |

Hidden files and folders (`.git`, `.obsidian`, ...), `node_modules` and `__pycache__` are always left out.
Folders given on the command line (`kura ~/a ~/b`) replace the roots of the config file for that run.

### What kura shows

| File | Shown as | Title in the list | Date in the list |
| --- | --- | --- | --- |
| `.mdk` | a report (see above) | the `# heading` | `YYYYMMDD` / `YYYY-MM-DD` at the start of the name, else `updated` / `date` / `created` in the front matter, else the modification time |
| `.md` | rendered Markdown | the file name (as in Obsidian) | the same |
| `.html`, `.htm` | the file as is | `<title>`, else the first `<h1>` | the same |
| anything else | the file as is, or a download | (listed under "Other files") | |

Notes can link to local files outside the roots with `file://` links; kura serves those files, and only those.

## Install

kura needs [Node.js](https://nodejs.org/) 22.18 or later. It is not on npm yet: install it from a clone.

```bash
git clone https://github.com/okue/kurabako && cd kurabako
npm install                        # installs the dependencies and builds dist/
npm link                           # puts kura on your PATH
```

- **Node version managers (fnm, nvm, ...)**: `npm link` puts `kura` under the Node version in use, so it is gone
  after you switch versions. Link it into a folder on your PATH instead:
  `ln -s "$PWD/dist/cli.js" ~/.local/bin/kura`.
- **Not `npx kura`**: when kura is not installed, npx runs the unrelated `kura` package on npm.

Then, as you need them:

| For | Run |
| --- | --- |
| Agents that write `.mdk` and use `kura search` | `kura skill install` |
| A list of folders to serve and search | `kura init ~/notes ~/work/reports` |
| kura running in the background (macOS) | `kura service install` |

To upgrade:

```bash
git pull && npm install            # in the clone: rebuilds dist/
kura skill install                 # the skill may have changed
kura service restart               # if kura runs in the background
```

To remove it:

```bash
kura service uninstall             # if kura runs in the background
kura skill uninstall
npm uninstall -g kurabako          # or rm ~/.local/bin/kura, if you linked it there
rm -rf ~/.cache/kura               # the search cache (the config in ~/.config/kura stays)
```

## Command reference

| Command | What it does |
| --- | --- |
| `kura` | Show the help |
| `kura lint SRC.mdk...` | Check `.mdk` reports |
| `kura export SRC.mdk [-o OUT] [--embed] [--open]` | Write an `.mdk` report as one HTML file |
| `kura extract SRC.html [-o OUT]` | Get the `.mdk` source back from an exported report |
| `kura search QUERY... [-n N] [--json] [--root DIR]` | Find sections of the pages in the roots |
| `kura show PATH[:START-END] [--outline]` | Print a page, one section of it, or its outline |
| `kura skill install \| uninstall [--claude] [--codex] [--force]` | Install the `.mdk` writing guide as an agent skill |
| `kura serve [ROOT...] [--port N] [--host H] [--open]` | Serve the roots in the config, or these folders (`kura ROOT...` for short) |
| `kura build [ROOT...] [-o OUT] [--base PATH]` | Write the roots as a static site (default `./site`) |
| `kura check` | Show the config and count the files in each root |
| `kura init [ROOT...] [--force]` | Write a config file |
| `kura service install \| uninstall \| restart \| status \| logs` | Run kura in the background (macOS) |

`serve`, `build`, `check`, `init`, `search`, `show` and `service` take `--config PATH`.

## License

[MIT](LICENSE)
