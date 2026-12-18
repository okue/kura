---
type: howto
tags: [setup]
created: 2026-12-01
updated: 2026-12-16
source:
  - https://github.com/okue/kurabako
---

# Getting started with kura

- Point kura at the folders where your notes already live.
- Every `.md`, `.mdk` and `.html` file shows up in one folder tree.
- Search covers titles, tags and the full text.

## Install

```bash
uv tool install kura
kura init ~/notes ~/work/reports
kura serve --open
```

## How a request flows

```mermaid
flowchart LR
  B[Browser] -->|GET /notes/x.md| K[kura]
  K -->|reads| F[(Your folders)]
  K -->|HTML| B
```

See also [[Writing notes with front matter]] and the [[Weekly review]] checklist.

> [!tip]
> Run `kura service install` on macOS to keep kura running in the background.
