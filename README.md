# kura

**kura** (蔵, a traditional Japanese storehouse) is a small local server for reading the notes you keep in plain folders.
Point it at your Obsidian vault, a folder of reports, the HTML a coding agent wrote last week — and browse all of
them in one folder tree at `http://127.0.0.1:8780/`.

![The kura index: a folder tree on the left, files with tags and filters on the right](docs/index.png)

- **One tree for many folders.** Each folder ("root") gets a section; subfolders nest under it.
- **Three formats.** `.md` notes are rendered (front matter, `[[wikilinks]]`, callouts, mermaid, footnotes,
  backlinks), `.html` files are served as they are, and `.mdk` reports get their own fixed look (see below).
- **Search and filters.** Titles, tags and full text, plus filters for the `type` and `tags` front matter keys.
- **Nothing to build.** Pages render on request, so a saved file shows up on reload. The config reloads by itself too.
  To publish, `kura build` writes the same pages as a static site (see [Publishing](#publishing-github-pages)).

## Install

kura needs Python 3.14 or later (uv installs it for you). With [uv](https://docs.astral.sh/uv/):

```bash
uv tool install git+https://github.com/okue/kura
```

or with pip: `pip install git+https://github.com/okue/kura`.

To let Claude Code or Codex write `.mdk` reports, install the writing guide as a skill:

```bash
kura skill install     # ~/.claude/skills/kura and ~/.agents/skills/kura, for each agent found
```

## Quick start

```bash
kura serve ~/notes ~/work/reports --open   # serve these folders right away
```

To keep a list of folders, write a config file and run `kura serve` with no folders:

```bash
kura init ~/notes ~/work/reports           # writes ~/.config/kura/config.toml
kura check                                 # shows what kura found in each folder
kura serve                                 # serves http://127.0.0.1:8780/
```

On macOS, `kura service install` keeps kura running in the background (launchd): it starts at login and restarts if
it stops. `kura service status | restart | logs | uninstall` manage it.

## Configuration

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

## What kura shows

| File | Shown as | Title in the list | Date in the list |
| --- | --- | --- | --- |
| `.md` | rendered Markdown | the file name (as in Obsidian) | `YYYYMMDD` / `YYYY-MM-DD` at the start of the name, else `updated` / `date` / `created` in the front matter, else the modification time |
| `.mdk` | a report (see below) | the `# heading` | the same |
| `.html`, `.htm` | the file as is | `<title>`, else the first `<h1>` | the same |
| anything else | the file as is, or a download | (listed under "Other files") | |

Notes can link to local files outside the roots with `file://` links; kura serves those files, and only those.

## `.mdk` reports

`.mdk` ("markdown kura") is GitHub-flavored Markdown with a few extensions for reports — Obsidian callouts, colored
table cells (`[text]{.bad}`), badges, cards, numbered pins, mermaid with named colors — and **a fixed look**:
authors never write CSS, and anything that would change the look is an error.

![An .mdk report: a callout, a table with colored cells and a mermaid diagram](docs/report.png)

```bash
kura lint report.mdk                          # check the rules
kura export report.mdk --open                 # one self-contained HTML file to hand over
kura export report.mdk --embed                # ... with relative images and audio inside it
kura extract report.html -o report.mdk        # the .mdk is embedded in the export, so you can get it back
```

Inside kura, `.mdk` files render on request with a bar on top; rule violations show as a banner instead of failing.

Every part is shown in [`examples/catalog.mdk`](examples/catalog.mdk), and the writing guide
is [`skills/kura/SKILL.md`](skills/kura/SKILL.md). That guide is also an agent skill: `kura skill install` copies it,
catalog included, into `~/.claude/skills/kura` (Claude Code, or `$CLAUDE_CONFIG_DIR/skills`) and
`~/.agents/skills/kura` (Codex). Then ask the agent to "write the report as .mdk". `--claude` or `--codex` picks one
agent. Run `kura skill install` again after upgrading kura (or editing `skills/kura`); `kura skill uninstall` removes
it.

> [!NOTE]
> GitHub does not render `.mdk` files as Markdown; it shows the source. The syntax degrades gracefully, though:
> tables, lists, code and mermaid read fine, while `[text]{.ok}` spans and kura's callout colors do not.

## Publishing (GitHub Pages)

`kura build` writes what kura serve shows as plain files, so any static host can serve it:

```sh
kura build ~/notes -o site --base /notes/   # or no folders: the roots in the config
```

- Notes and reports become `x.md.html` next to their source, which the Source link shows. Other files are copied.
- The index works as it does under kura serve: folder URLs, filters, and full-text search (in the browser, from
  `_kura/search.json`).
- `--base` is the URL path the site lives at: `/<repo>/` for a GitHub Pages project site, `/` (the default) for a
  user site or a custom domain.
- `file://` links to files outside the roots are dropped, and the index does not show where the roots are.
  Everything inside the roots is published, so build only folders that may be public.
- The output folder is emptied on each build. kura only writes into an empty folder or an earlier build.

To publish a folder in a repository with GitHub Actions (Settings → Pages → Source: GitHub Actions):

```yaml
# .github/workflows/pages.yml
on:
  push:
    branches: [main]
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deploy.outputs.page_url }}
    steps:
      - uses: actions/checkout@v7
      - uses: astral-sh/setup-uv@v10
      - run: uvx --python 3.14 --from git+https://github.com/okue/kura kura build notes -o site --base "/${{ github.event.repository.name }}/"
      - uses: actions/upload-pages-artifact@v5
        with:
          path: site
      - id: deploy
        uses: actions/deploy-pages@v5
```

## Command reference

| Command | What it does |
| --- | --- |
| `kura` | Show the help |
| `kura serve [ROOT...] [--port N] [--host H] [--open]` | Serve the roots in the config, or these folders (`kura ROOT...` for short) |
| `kura build [ROOT...] [-o OUT] [--base PATH]` | Write the roots as a static site (default `./site`) |
| `kura check` | Show the config and count the files in each root |
| `kura init [ROOT...] [--force]` | Write a config file |
| `kura export SRC.mdk [-o OUT] [--embed] [--open]` | Write an `.mdk` report as one HTML file |
| `kura lint SRC.mdk...` | Check `.mdk` reports |
| `kura extract SRC.html [-o OUT]` | Get the `.mdk` source back from an exported report |
| `kura service install \| uninstall \| restart \| status \| logs` | Run kura in the background (macOS) |
| `kura skill install \| uninstall [--claude] [--codex] [--force]` | Install the `.mdk` writing guide as an agent skill |

`serve`, `build`, `check`, `init` and `service` take `--config PATH`.

## License

[MIT](LICENSE)
