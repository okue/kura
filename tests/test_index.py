import os
import time

import pytest

from kura.config import Root
from kura.index import backlinks, files, link_names, md_heading, name_date, page_info, plain_text, split_front_matter


@pytest.mark.parametrize(
    "name, date",
    [
        ("20261215_report.html", "2026-12-15"),
        ("2026-12-15-note.md", "2026-12-15"),
        ("02b6d751-f60d-4736.html", ""),
        ("20261399_x.html", ""),
    ],
)
def test_name_date(name, date):
    assert name_date(name) == date


def test_md_heading_skips_code_blocks():
    assert md_heading("```\n# not this\n```\n\n# This `code` #\n") == "This code"


def test_front_matter():
    meta, body = split_front_matter("---\ntags: [a, b]\n---\nbody\n")
    assert meta == {"tags": ["a", "b"]} and body.strip() == "body"
    assert split_front_matter("---\n: [\n---\nbody\n")[0] == {}  # broken YAML is ignored
    assert split_front_matter("no front matter")[0] == {}


def test_page_info(tmp_path):
    md = tmp_path / "Note.md"
    md.write_text("---\ntype: tip\ntools: kura\ncreated: 2026-01-02\n---\n# Heading\n", encoding="utf-8")
    info = page_info(md)
    assert (info["kind"], info["title"], info["type"], info["date"]) == (
        "md",
        "Note",  # .md notes are titled by file name, like Obsidian
        "tip",
        "2026-01-02",
    )
    mdk = tmp_path / "20261201_r.mdk"
    mdk.write_text("---\ndate: 2026-12-09\n---\n\n# Title [x]{.ok}\n", encoding="utf-8")
    assert (page_info(mdk)["kind"], page_info(mdk)["title"], page_info(mdk)["date"]) == ("mdk", "Title x", "2026-12-01")
    html = tmp_path / "page.html"
    html.write_text("<html><body><h1>From <b>h1</b></h1></body></html>", encoding="utf-8")
    assert page_info(html)["title"] == "From h1"


def test_plain_text_drops_markdown_syntax(tmp_path):
    p = tmp_path / "a.mdk"
    p.write_text(
        "---\ndate: 2026-12-16\n---\n# Title\n\n> [!tip] Good\n> **bold** `code`\n\n"
        "| a | b |\n|---|:-:|\n| [x]{.ok} | y |\n",
        encoding="utf-8",
    )
    assert plain_text(p) == "Title Good bold code a b x y"


def test_listing_follows_changes(tmp_path):
    root = Root("r", tmp_path.resolve())
    (tmp_path / "a.md").write_text("a")
    assert [rel for _, rel in files(root)] == ["a.md"]
    (tmp_path / "sub").mkdir()
    (tmp_path / "sub" / "b.md").write_text("b")
    assert [rel for _, rel in files(root)] == ["a.md", "sub/b.md"]
    (tmp_path / "sub" / "b.md").rename(tmp_path / "sub" / "c.md")
    (tmp_path / "a.md").unlink()
    assert [rel for _, rel in files(root)] == ["sub/c.md"]


def test_listing_is_reused_until_a_folder_changes(tmp_path):
    (tmp_path / "sub").mkdir()
    (tmp_path / "sub" / "a.md").write_text("a")
    old = time.time() - 60
    for d in (tmp_path, tmp_path / "sub"):
        os.utime(d, (old, old))
    root = Root("r", tmp_path.resolve())
    first = files(root)
    assert files(root) is first  # no folder changed: no walk
    (tmp_path / "sub" / "b.md").write_text("b")
    assert [rel for _, rel in files(root)] == ["sub/a.md", "sub/b.md"]


def test_recent_folders_are_scanned_again(tmp_path):
    (tmp_path / "a.md").write_text("a")  # the folder changed just now
    root = Root("r", tmp_path.resolve())
    assert files(root) is not files(root)


def test_link_names(tmp_path):
    p = tmp_path / "n.md"
    p.write_text(
        "[[Other note]] [[folder/Deep.md|alias]] [[With heading#h]] ![[img.png]]\n"
        "[a](./Research/20261215_report.html?x=1#y) [b](<My%20file.md>) <a href='../x/page.htm'>c</a>\n",
        encoding="utf-8",
    )
    assert link_names(p) == {
        "Other note",
        "Deep",
        "With heading",
        "img.png",
        "20261215_report.html",
        "My file.md",
        "page.htm",
    }


def test_backlinks(tmp_path):
    (tmp_path / "Target.md").write_text("# t")
    (tmp_path / "a.md").write_text("[[Target]]")
    (tmp_path / "b.mdk").write_text("[t](./Target.md)")
    (tmp_path / "c.md").write_text("Target is only mentioned")
    (tmp_path / "d.html").write_text("<a href='Target.md'>t</a>")  # only notes count
    root = Root("r", tmp_path.resolve())
    assert backlinks(root, "Target.md") == ["a.md", "b.mdk"]
