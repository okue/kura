---
name: kura
description: "Write research or design reports as .mdk (Markdown for kura) — tables, callouts, mermaid and hand-drawn SVG with a fixed look and no CSS — then read them in kura or export them as one self-contained HTML file. Use it when asked for a kura or .mdk report (\"write it with kura\", \"as an .mdk\", \"/kura\"), or when your instructions make kura the default for reports; otherwise do not use it every time you make HTML. Also use it to find earlier reports and notes (kura search) before researching a topic again."
---

# kura

You write Markdown in an `.mdk` file; `kura` checks it and renders it with a fixed template (`assets/mdk.html` in kura). Only the template decides the look: you never write CSS.

## Commands

```bash
kura lint report.mdk                         # check only
kura export report.mdk [-o out.html] [--embed] [--open]
kura extract report.html [-o report.mdk]     # recover the .mdk embedded in an exported report
```

- Violations print as `file:line: message` and nothing is written. Fix them and run again.
- Put the `.mdk` in a folder that kura serves and it is readable right away at `http://127.0.0.1:8780/` — no export needed. Export only when you need a single file to hand over.
- Mermaid diagrams are drawn when the page opens (loaded from a CDN).
- `--embed` puts relative audio and images (the `src` of `<audio>`, `<img>`, ...) into the HTML, so one file is enough to share. Paths are relative to the HTML being written. The `.mdk` keeps the paths.
- The `.mdk` source is embedded in the HTML (not shown). To change an exported report, `kura extract` it, edit, and export again. Do not edit the HTML by hand: the TOC, ids and diagrams would drift.
- Every part is shown in `examples/catalog.mdk`. Open it in kura, or `kura export examples/catalog.mdk --open`.

## Finding earlier reports

Before researching a topic, look for what was written before. Read only the sections you need, not whole files:

```bash
kura search cache latency           # sections that contain every word, best first
kura show PATH --outline            # the sections of one page, with their lines and sizes
kura show PATH:21-48                # those lines; PATH:21 prints the section around line 21
```

- Each hit is `PATH:START-END  Title › Heading`, then the date and a snippet. `kura show` takes PATH as printed (`root/path`, or `./path` with `--root`). HTML pages print as text.
- Query: words (an English word also matches longer words it starts: `cach` finds `cache`), `"a phrase"`, `-word` to leave out, `tag:x`, `type:x`, `in:folder` (or `in:root/folder`), `after:2026-12-01`, `before:2026-12-01`.
- It searches the folders in kura's config; `--root DIR` searches a folder instead. `-n 20` lists more, `--json` adds file paths and URLs.
- Exit code 1 means nothing matched: try fewer or other words.

## Writing

```markdown
---
date: 2026-12-09
meta: "Ticket: [ABC-123](https://example.com) / phase 1"   # a short line under the title
---

# Title

## 1. Heading
```

- Write exactly one h1 (`# Title`), right after the front matter. Do not skip heading levels (no h4 right after an h2).
- Four or more h2 add a table of contents.
- Headings may carry badges. Badge text stays out of the TOC and the heading ids.

## Parts

| Part | How to write it |
|---|---|
| Tables, lists, code, links, footnotes, checkboxes | GFM. Right-align a column with `---:`. Links must be http(s), mailto or relative (`./other.html`); `file://` and the like are errors because they do not open for other readers |
| Callouts | As in Obsidian: `> [!type] Title`. The title is optional. `[!type]-` folds it (`+` starts open) |
| Cell colors, row emphasis | Write a cell as `[too slow]{.bad}` to color it (`info`, `ok`, `ask`, `warn`, `bad`). Make the first cell of a row `[A]{.key}` to bold the row. Combine: `[C (rejected)]{.key .bad}`. Both are errors outside tables (use a badge in text) |
| Diagrams | ` ```mermaid `. No colors: name them with `class name bad` or `name:::bad` (flowchart, stateDiagram). `style`, `classDef` and the like are errors |

Callout types: `note` (blue), `tip` (green), `question` (purple — decisions needed), `warning` (yellow), `danger` (red). Obsidian's aliases (`info`, `success`, `bug`, ...) work too.

### Raw HTML (only when Markdown cannot do it)

| Part | How to write it |
|---|---|
| Badge | `<span class="badge ok">OK</span>` |
| Cards | Side by side: `<div class="cards"><div class="card ok">…</div>…</div>`. One card around a section: `<div class="card">`, a blank line, then start with `### Heading` (e.g. one section per item). A color class thickens the top border |
| Numbered pin | `<span class="pin">2</span>`. At the start of a `###` heading, the TOC shows the pin too. Color classes work |
| Side note | `<small class="muted">Source: …</small>` (one quiet line, e.g. a source) |
| Two columns | `<div class="cols"><div>…</div><div>…</div></div>` (one column on narrow screens) |
| Folding | `<details><summary>Title</summary>…</details>` |
| Tables with merged cells | `<table>` with `rowspan` / `colspan`. Number cells: `<td class="num">`. Markdown does not work inside, so write `<code>` and the like |
| Hand-drawn SVG | Boxes `rect.box`, lines `path.edge` (with an arrowhead; `hot` for red, `dash` for dashed), text `text.label` (`sub` for small gray) |
| Text diffs | Wrong characters `<span class="miss">recieve</span>` (red; `miss warn` for yellow), missing ones `recei<span class="gap">‸p</span>t`. In a table cell they do not paint the cell |
| Audio | `<audio controls preload="none" src="./a.wav"></audio>`. `preload="none"` loads nothing until play; playing one pauses the others. Use a relative `src`, and `--embed` to ship one file |

- The color classes `info` / `ok` / `ask` / `warn` / `bad` / `key` are shared by badges, cards, SVG boxes and text, mermaid and table cells. Without one, a part is gray or white. `muted` makes text gray.
- To write Markdown inside raw HTML, leave blank lines around the tags.
- Tags, attributes and classes are fixed. `<style>`, look-changing attributes (`style`, `fill`, `color`, ...) and classes that are not parts are errors.

## Tables and layout

- In comparison tables, show good / bad / unclear with cell colors (`ok`, `bad`, `warn`), so the differences show without reading.
- Keep the first column of a comparison table to short names (`A`, `S1`, ...). Put long descriptions in another table or a list: a long first column squeezes itself thin in wide tables.
- Use `cols` only for small tables or text side by side. Wide diagrams shrink until they are unreadable; stack diagrams vertically.

## Adding parts

Add the CSS between `/* parts */` and `/* /parts */` in kura's `assets/mdk.html`; classes defined there become allowed automatically. Add the part to `examples/demo/catalog.mdk` in the repository and to the tables above as well. Never add styling inside a report.
