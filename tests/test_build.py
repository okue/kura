import json
import re
from pathlib import Path

import pytest

from kura import build, urls
from kura.cli import main
from kura.config import Config, ConfigError, make_roots

NOTE = """---
type: tip
tags: [hooks]
---

# Hooks

See [[Other]], [the report](../Research/plan.mdk#goal), [the site](https://example.com/a.md),
[the data](../Research/data.csv) and [a local file](file:///etc/hosts).
"""

REPORT = """---
title: Plan
---

# Plan

## Goal

Back to [the note](../Notes/Hooks.md).
"""


@pytest.fixture
def vault(tmp_path: Path) -> Path:
    v = tmp_path / "vault"
    (v / "Notes").mkdir(parents=True)
    (v / "Research").mkdir()
    (v / "Notes" / "Hooks.md").write_text(NOTE, encoding="utf-8")
    (v / "Notes" / "Other.md").write_text("# Other\n\nwordinbody\n", encoding="utf-8")
    (v / "Research" / "plan.mdk").write_text(REPORT, encoding="utf-8")
    (v / "Research" / "chart.png").write_bytes(b"\x89PNG")
    (v / "Research" / "data.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    return v


def run(vault: Path, out: Path, base: str = "/") -> build.Result:
    return build.build(Config(make_roots([str(vault)])), out, base)


def hrefs(page: Path) -> list[str]:
    return re.findall(r'href="([^"]*)"', page.read_text(encoding="utf-8"))


def test_writes_pages_sources_folders_and_assets(vault, tmp_path):
    out = tmp_path / "site"
    result = run(vault, out)
    assert (result.pages, result.files) == (3, 5)
    for rel in [
        "index.html",
        ".nojekyll",
        "favicon.svg",
        "_kura/assets/style.css",
        "_kura/assets/index.js",
        "_kura/search.json",
        "_kura/data.js",
        "vault/index.html",
        "vault/Notes/index.html",
        "vault/Notes/Hooks.md",
        "vault/Notes/Hooks.md.txt",
        "vault/Notes/Hooks.md.html",
        "vault/Research/plan.mdk.txt",
        "vault/Research/plan.mdk.html",
        "vault/Research/chart.png",
        "vault/Research/data.csv",
        "vault/Research/data.csv.txt",
    ]:
        assert (out / rel).is_file(), rel
    assert not (out / "_kura/assets/index.html").exists()  # templates stay home
    # Every index page loads the one file list instead of carrying a copy.
    folder_index = (out / "vault/Notes/index.html").read_text(encoding="utf-8")
    assert folder_index == (out / "index.html").read_text(encoding="utf-8")
    assert "const DATA" not in folder_index and '<script src="/_kura/data.js"></script>' in folder_index
    corpus = json.loads((out / "_kura/search.json").read_text(encoding="utf-8"))
    assert {d["path"] for d in corpus} == {"vault/Notes/Hooks.md", "vault/Notes/Other.md", "vault/Research/plan.mdk"}
    assert any("wordinbody" in d["text"] for d in corpus)


def test_links_point_at_the_built_pages_under_the_base(vault, tmp_path):
    out = tmp_path / "site"
    run(vault, out, base="kura")
    note = hrefs(out / "vault/Notes/Hooks.md.html")
    assert "/kura/_kura/assets/style.css" in note
    assert "/kura/vault/Notes/Other.md.html" in note  # [[Other]]
    assert "../Research/plan.mdk.html#goal" in note  # relative link to a report
    assert "../Research/data.csv.txt" in note  # browsers download .csv but show .txt
    assert '"href": "/kura/vault/Research/data.csv.txt"' in (out / "_kura/data.js").read_text(encoding="utf-8")
    assert (out / "vault/Research/data.csv.txt").read_bytes() == (vault / "Research/data.csv").read_bytes()
    assert "https://example.com/a.md" in note  # other sites stay as they are
    assert "/kura/vault/Notes/Hooks.md.txt" in note  # Source: a .txt copy, which web servers show as text
    assert "/kura/#search" in note
    report = hrefs(out / "vault/Research/plan.mdk.html")
    assert "/kura/favicon.svg" in report
    assert "/kura/vault/Research/plan.mdk.txt" in report
    assert (out / "vault/Research/plan.mdk.txt").read_bytes() == (vault / "Research/plan.mdk").read_bytes()
    assets = out / "_kura/assets"
    assert "url(favicon.svg)" in (assets / "style.css").read_text(encoding="utf-8")
    assert (assets / "favicon.svg").is_file()
    assert "../Notes/Hooks.md.html" in report and "/kura/vault/Research/" in report
    index = (out / "index.html").read_text(encoding="utf-8")
    assert 'const SITE = {"base": "/kura/", "static": true}' in index
    assert 'src="/kura/_kura/assets/index.js"' in index


def test_publishes_no_local_paths(vault, tmp_path):
    out = tmp_path / "site"
    run(vault, out)
    for page in out.rglob("*.html"):
        body = page.read_text(encoding="utf-8")
        assert str(vault) not in body and "/etc/hosts" not in body and "_kura/local" not in body, page
    data = (out / "_kura/data.js").read_text(encoding="utf-8").removeprefix("const DATA = ").removesuffix(";\n")
    roots = json.loads(data)["roots"]
    assert [r["path"] for r in roots] == [""]
    hooks = next(p for f in roots[0]["folders"] for p in f["pages"] if p["name"] == "Hooks.md")
    assert hooks["href"] == "/vault/Notes/Hooks.md.html"


def test_serve_is_unchanged_after_a_build(vault, tmp_path):
    run(vault, tmp_path / "site", base="/kura/")
    assert urls.site() == urls.Site()
    assert urls.url("vault/a.md") == "/vault/a.md" and urls.raw_url("vault/a.md") == "/vault/a.md?raw=1"


def test_a_folder_with_its_own_index_html_keeps_it(vault, tmp_path):
    (vault / "Research" / "index.html").write_text("<h1>mine</h1>", encoding="utf-8")
    result = run(vault, tmp_path / "site")
    assert (tmp_path / "site/vault/Research/index.html").read_text(encoding="utf-8") == "<h1>mine</h1>"
    assert any("vault/Research/index.html" in p for p in result.problems)


def test_rebuild_replaces_an_earlier_build(vault, tmp_path):
    out = tmp_path / "site"
    run(vault, out)
    (vault / "Notes" / "Other.md").unlink()
    run(vault, out)
    assert not (out / "vault/Notes/Other.md.html").exists()


def test_refuses_folders_it_could_damage(vault, tmp_path):
    cfg = Config(make_roots([str(vault)]))
    with pytest.raises(ConfigError, match="inside the root"):
        build.build(cfg, vault / "site")
    with pytest.raises(ConfigError, match="contains the root"):
        build.build(cfg, tmp_path)
    mine = tmp_path / "mine"
    mine.mkdir()
    (mine / "keep.txt").write_text("x", encoding="utf-8")
    with pytest.raises(ConfigError, match="not empty"):
        build.build(cfg, mine)
    assert (mine / "keep.txt").is_file()


def test_static_href():
    assert build.static_href("b.md") == "b.md.html"
    assert build.static_href("../x/b.MDK?raw=1#top") == "../x/b.MDK.html?raw=1#top"
    assert build.static_href("#top") == "#top"
    assert build.static_href("/abs/b.md") == "/abs/b.md"
    assert build.static_href("https://example.com/b.md") == "https://example.com/b.md"
    assert build.static_href("mailto:a@example.com") == "mailto:a@example.com"
    assert build.static_href("image.png") == "image.png"


def test_normalize_base():
    assert [urls.normalize_base(b) for b in ["", "/", "kura", "/kura", "/kura/", "a/b"]] == [
        "/",
        "/",
        "/kura/",
        "/kura/",
        "/kura/",
        "/a/b/",
    ]


def test_cli(vault, tmp_path, capsys):
    out = tmp_path / "site"
    assert main(["build", str(vault), "-o", str(out), "--base", "/kura/"]) == 0
    assert "3 pages, 5 files, served at /kura/" in capsys.readouterr().out
    assert (out / "vault/Notes/Hooks.md.html").is_file()
    assert main(["build", str(tmp_path / "nope"), "-o", str(out)]) == 2
