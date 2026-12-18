import json
import os
from urllib.parse import quote

import pytest
from conftest import get, text, url

# ---------------------------------------------------------------- index


def test_index_groups_files_by_folder(site):
    _, body = text(site, "/_kura/api/index")
    vault, gone = json.loads(body)["roots"]
    assert [f["dir"] for f in vault["folders"]] == ["Notes", "Research"]  # no .git, no ignored Views
    research = vault["folders"][1]
    assert [(p["name"], p["kind"], p["title"], p["date"]) for p in research["pages"]] == [
        ("20261215_report.html", "html", "Report", "2026-12-15"),
        ("design.mdk", "mdk", "Design summary done", "2026-12-14"),
    ]
    assert [o["name"] for o in research["others"]] == ["20261210_db.sqlite"]
    hooks = next(p for p in vault["folders"][0]["pages"] if p["name"] == "Hooks basics.md")
    assert (hooks["type"], hooks["tags"], hooks["date"]) == (
        "tip",
        ["hooks"],
        "2026-12-01",
    )
    assert gone["missing"] is True


def test_index_page_and_folder_urls(site):
    status, body = text(site, "/")
    assert status == 200 and "const DATA = " in body and "const TEXT = " in body and 'lang="en"' in body
    assert text(site, "/vault/Notes/")[0] == 200
    status, headers, _ = get(site, "/vault/Notes")
    assert status == 302 and headers["Location"] == "/vault/Notes/"
    status, headers, _ = get(site, "/vault")
    assert status == 302 and headers["Location"] == "/vault/"


# ---------------------------------------------------------------- the three formats


def test_md_page(site):
    status, body = text(site, url("vault", "Notes", "Hooks basics.md"))
    assert status == 200
    assert f'href="{url("vault", "Notes", "調査メモ.md")}"' in body  # [[調査メモ]] is found by file name
    assert 'class="wikilink missing"' in body
    assert '<pre class="mermaid">' in body and "mermaid.esm.min.mjs" in body
    assert 'class="badge type-tip" href="/vault/?type=tip"' in body
    assert "<dt>tools</dt><dd>claude-code</dd>" in body  # not a filter: shown like any other key
    assert "Linked from" in body and "調査メモ" in body


def test_md_rewrites_file_links(site):
    _, body = text(site, url("vault", "Notes", "調査メモ.md"))
    assert "/_kura/local?p=" + quote(str(site["outside"] / "linked.html")) in body


def test_raw_source(site):
    status, headers, body = get(site, url("vault", "Notes", "Hooks basics.md") + "?raw=1")
    assert status == 200 and headers["Content-Type"].startswith("text/plain") and body.startswith(b"---")
    status, _, body = get(site, url("vault", "Research", "design.mdk") + "?raw=1")
    assert status == 200 and b"color: red" in body


def test_mdk_page_shows_errors_but_still_renders(site):
    status, body = text(site, url("vault", "Research", "design.mdk"))
    assert status == 200
    assert '<meta name="generator" content="kura">' in body and "<title>Design summary</title>" in body
    assert '<div id="kura-bar">' in body and '<div id="kura-errors">' in body
    assert "This report breaks 1 rule." in body and "line 7" in body and "style is not allowed" in body
    assert body.index('<div id="kura-bar">') < body.index("<h1")


def test_html_and_others_are_served_as_is(site):
    status, headers, body = get(site, url("vault", "Research", "20261215_report.html"))
    assert status == 200 and headers["Content-Type"] == "text/html; charset=utf-8"
    assert body == (site["vault"] / "Research" / "20261215_report.html").read_bytes()
    status, headers, _ = get(site, url("vault", "Research", "20261210_db.sqlite"))
    assert status == 200 and headers["Content-Disposition"].startswith("attachment")


def test_text_files_that_browsers_download_come_as_plain_text(site):
    for name in ("data.csv", "config.toml"):
        (site["vault"] / "Research" / name).write_text("a = 1\n", encoding="utf-8")
        status, headers, body = get(site, url("vault", "Research", name))
        assert status == 200 and headers["Content-Type"] == "text/plain; charset=utf-8", name
        assert "Content-Disposition" not in headers and body == b"a = 1\n"


def test_head_has_no_body(site):
    status, headers, body = get(site, url("vault", "Research", "20261215_report.html"), method="HEAD")
    assert status == 200 and int(headers["Content-Length"]) > 0 and body == b""


def test_assets_and_favicon(site):
    assert get(site, "/favicon.ico")[1]["Content-Type"].startswith("image/svg+xml")
    assert get(site, "/_kura/assets/index.js")[0] == 200


# ---------------------------------------------------------------- what is never served


@pytest.mark.parametrize(
    "path",
    [
        "/vault/../outside/secret.html",
        "/vault/%2e%2e/outside/secret.html",
        "/vault/Notes/../../outside/secret.html",
        "/vault/.git/config",
        "/vault/Views/hidden.md/../../.git/config",
        "/_kura/assets/../server.py",
        "/_kura/assets/%2e%2e%2fserver.py",
        "/nope/x.md",
    ],
)
def test_refuses_outside_and_hidden(site, path):
    assert get(site, path)[0] == 404


def test_refuses_foreign_host(site):
    """A page on another domain must not reach kura through DNS rebinding."""
    assert get(site, "/", host="evil.example")[0] == 403
    assert get(site, "/", host=f"localhost:{site['port']}")[0] == 200


def test_local_serves_only_linked_files(site):
    assert get(site, "/_kura/local?p=" + quote(str(site["outside"] / "linked.html")))[0] == 200
    assert get(site, "/_kura/local?p=" + quote(str(site["outside"] / "secret.html")))[0] == 404


# ---------------------------------------------------------------- search and reload


def test_search_reads_body_but_not_scripts(site):
    _, body = text(site, "/_kura/api/search?q=zebra")
    assert [r["path"] for r in json.loads(body)["results"]] == ["vault/Research/20261215_report.html"]
    _, body = text(site, "/_kura/api/search?q=notfound")
    assert json.loads(body)["results"] == []


def test_config_is_reloaded(site):
    more = site["tmp"] / "more"
    more.mkdir()
    (more / "a.md").write_text("# a", encoding="utf-8")
    with site["config"].open("a", encoding="utf-8") as f:
        f.write(f'\n[[roots]]\nname = "more"\npath = "{more}"\n')
    st = site["config"].stat()
    os.utime(site["config"], (st.st_atime, st.st_mtime + 5))
    _, body = text(site, "/_kura/api/index")
    assert [r["name"] for r in json.loads(body)["roots"]] == ["vault", "gone", "more"]


def test_broken_config_keeps_the_previous_one(site):
    site["config"].write_text("roots = [", encoding="utf-8")
    st = site["config"].stat()
    os.utime(site["config"], (st.st_atime, st.st_mtime + 5))
    _, body = text(site, "/_kura/api/index")
    assert [r["name"] for r in json.loads(body)["roots"]] == ["vault", "gone"]


def test_md_callouts(site):
    note = site["vault"] / "Notes" / "Callouts.md"
    note.write_text("> [!tip]\n> Plain tip\n\n> [!warning]- Folded\n> Hidden\n", encoding="utf-8")
    _, body = text(site, url("vault", "Notes", "Callouts.md"))
    assert '<div class="callout ok">' in body and "[!tip]" not in body
    assert '<details class="callout warn">' in body and '<summary class="callout-title">Folded</summary>' in body
