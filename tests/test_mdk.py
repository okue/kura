from pathlib import Path

import pytest

from kura import mdk

CATALOG = Path(__file__).resolve().parents[1] / "examples" / "demo" / "catalog.mdk"


def render(body: str, **kw) -> tuple[str, list[tuple[int | None, str]]]:
    page, report = mdk.render_text("---\ndate: 2026-12-16\n---\n\n# Title\n\n" + body, **kw)
    return page, report.errors


def test_catalog_has_no_errors():
    page, report = mdk.render(CATALOG)
    assert report.errors == []
    assert '<nav class="toc"' in page and '<pre class="mermaid">' in page and "mermaid.esm" in page


def test_page_structure():
    page, errors = render("## A\n\n> [!tip] Good\n> text\n\n| a |\n|---|\n| [x]{.ok} |\n")
    assert errors == []
    assert "<html>" in page and "<title>Title</title>" in page and "2026-12-16" in page
    assert '<div class="callout ok">\n<div class="callout-title">Good</div>' in page
    assert '<div class="table-wrap"><table>' in page and '<span class="ok">x</span>' in page
    assert "mermaid.esm" not in page  # no diagrams, no script


@pytest.mark.parametrize(
    "body, needle",
    [
        ('<div style="color:red">x</div>\n', "style"),
        ("<script>alert(1)</script>\n", "<script>"),
        ('<span class="nope">x</span>\n', "'nope'"),
        ("> [!nope] x\n", "[!nope]"),
        ("[a](file:///etc/passwd)\n", "file:///etc/passwd"),
        ("[a]{.bad} outside a table\n", "table cells"),
        ("| a | b |\n|---|---|\n| x | [k]{.key} |\n", "first cell"),
        ("```mermaid\nflowchart LR\n  A --> B\n  style A fill:#f00\n```\n", "colors or shapes"),
        ("```mermaid\nflowchart LR\n  A:::pink --> B\n```\n", "'pink'"),
        ("#### Too deep\n", "h1 to h4"),
        ("# Second title\n", "exactly one h1"),
    ],
)
def test_rule_violations(body, needle):
    _, errors = render(body)
    assert any(needle in message for _, message in errors), errors


def test_error_lines_are_sorted_and_point_at_the_source():
    _, errors = render("<b style='x'>a</b>\n\n#### deep\n")
    assert [line for line, _ in errors] == [7, 9]


def test_messages():
    _, errors = render("> [!nope] x\n")
    assert errors[0][1].startswith("There is no callout type [!nope]")


def test_source_roundtrip():
    text = "---\ndate: 2026-12-16\n---\n\n# T\n\n</script> & {{body}}\n"
    page, _ = mdk.render_text(text)
    assert mdk.extract_source(page) == text
    assert "{{body}}" in page  # slots inside the body are left alone
    assert mdk.extract_source("<html></html>") is None


def test_extract_reads_md_report_exports():
    page = '<script type="application/json" id="md-report-source">"# old"</script>'
    assert mdk.extract_source(page) == "# old"


def test_embed_media(tmp_path):
    (tmp_path / "a.png").write_bytes(b"\x89PNG")
    page, errors = render('<img src="./a.png" alt="a">\n\n<img src="./none.png" alt="b">\n', embed_base=tmp_path)
    assert 'src="data:image/png;base64,iVBORw=="' in page
    assert [m for _, m in errors] == ["--embed: ./none.png cannot be embedded (file not found)"]


def test_toc_needs_four_h2():
    assert '<nav class="toc"' not in render("## a\n## b\n## c\n")[0]
    assert '<nav class="toc"' in render("## a\n## b\n## c\n## d\n")[0]
