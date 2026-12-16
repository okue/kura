import tomllib
from pathlib import Path

import pytest

from kura.cli import main

GOOD = "---\ndate: 2026-12-16\n---\n\n# Title\n\nBody\n"
BAD = "---\ndate: 2026-12-16\n---\n\n# Title\n\n> [!nope] x\n"


@pytest.fixture(autouse=True)
def no_user_config(monkeypatch, tmp_path):
    monkeypatch.setenv("KURA_CONFIG", str(tmp_path / "user-config.toml"))


def test_version(capsys):
    with pytest.raises(SystemExit):
        main(["--version"])
    assert capsys.readouterr().out.startswith("kura ")


def test_init_and_check(tmp_path, capsys):
    notes = tmp_path / "notes"
    notes.mkdir()
    (notes / "a.md").write_text("# a")
    (notes / "b.mdk").write_text(GOOD)
    config = tmp_path / "config.toml"
    assert main(["init", str(notes), "--config", str(config)]) == 0
    assert tomllib.loads(config.read_text())["roots"][0]["name"] == "notes"
    assert main(["init", str(notes), "--config", str(config)]) == 2  # will not overwrite
    assert main(["check", "--config", str(config)]) == 0
    assert "md 1, mdk 1, html 0" in capsys.readouterr().out


def test_check_reports_missing_root(tmp_path):
    config = tmp_path / "config.toml"
    config.write_text(f'[[roots]]\npath = "{tmp_path / "none"}"\n')
    assert main(["check", "--config", str(config)]) == 1


def test_no_arguments_shows_the_help(capsys):
    assert main([]) == 0
    out = capsys.readouterr().out
    assert out.startswith("usage: kura") and "kura serve" in out


def test_serve_without_config_explains(capsys):
    assert main(["serve"]) == 2
    assert "kura init" in capsys.readouterr().err


def test_serve_refuses_non_folders(tmp_path, capsys):
    assert main([str(tmp_path / "none")]) == 2
    assert "not a folder" in capsys.readouterr().err


def test_export(tmp_path: Path, capsys):
    src = tmp_path / "r.mdk"
    src.write_text(GOOD)
    assert main(["export", str(src)]) == 0
    assert "<h1>Title</h1>" in (tmp_path / "r.html").read_text()


def test_export_refuses_violations(tmp_path, capsys):
    src = tmp_path / "r.mdk"
    src.write_text(BAD)
    assert main(["export", str(src)]) == 1
    assert not (tmp_path / "r.html").exists()
    assert f"{src}:7: " in capsys.readouterr().err


def test_lint(tmp_path, capsys):
    good, bad = tmp_path / "good.mdk", tmp_path / "bad.mdk"
    good.write_text(GOOD)
    bad.write_text(BAD)
    assert main(["lint", str(good)]) == 0
    assert main(["lint", str(good), str(bad)]) == 1
    assert "There is no callout type" in capsys.readouterr().err


def test_lint_missing_file(tmp_path, capsys):
    assert main(["lint", str(tmp_path / "none.mdk")]) == 2
    assert "none.mdk" in capsys.readouterr().err


def test_extract(tmp_path, capsys):
    src = tmp_path / "r.mdk"
    src.write_text(GOOD)
    main(["export", str(src), "-o", str(tmp_path / "out.html")])
    assert main(["extract", str(tmp_path / "out.html"), "-o", str(tmp_path / "back.mdk")]) == 0
    assert (tmp_path / "back.mdk").read_text() == GOOD
    (tmp_path / "plain.html").write_text("<html></html>")
    assert main(["extract", str(tmp_path / "plain.html")]) == 1
