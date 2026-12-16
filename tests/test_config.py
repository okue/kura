import tomllib
from pathlib import Path

import pytest

from kura.config import ConfigError, Root, Settings, default_config_path, example_config, load_config, make_roots


def write(tmp_path: Path, body: str) -> Path:
    p = tmp_path / "config.toml"
    p.write_text(body, encoding="utf-8")
    return p


def test_load(tmp_path):
    (tmp_path / "notes").mkdir()
    cfg = load_config(write(tmp_path, 'port = 9000\n[[roots]]\npath = "notes"\nignore = ["/a/", ""]\n'))
    assert cfg.port == 9000
    assert cfg.roots == (Root("notes", tmp_path / "notes", ("a",)),)  # relative to the config file


def test_old_lang_key_is_ignored(tmp_path):
    # kura used to have a Japanese UI (lang = "ja"); configs that still say so keep working.
    cfg = load_config(write(tmp_path, 'lang = "ja"\n[[roots]]\npath = "/tmp"\n'))
    assert cfg.port == 8780


def test_defaults(tmp_path):
    cfg = load_config(write(tmp_path, '[[roots]]\npath = "/tmp"\n'))
    assert cfg.port == 8780


@pytest.mark.parametrize(
    "body",
    [
        "port = 8780\n",  # no roots
        'port = "8780"\n[[roots]]\npath = "/tmp"\n',
        'port = true\n[[roots]]\npath = "/tmp"\n',
        'port = 70000\n[[roots]]\npath = "/tmp"\n',
        "roots = [",
    ],
)
def test_bad_config(tmp_path, body):
    with pytest.raises(ConfigError):
        load_config(write(tmp_path, body))


def test_missing_config(tmp_path):
    with pytest.raises(ConfigError, match="kura init"):
        load_config(tmp_path / "none.toml")


@pytest.mark.parametrize(
    "items",
    [
        [{"name": "_kura", "path": "/tmp"}],
        [{"name": "a/b", "path": "/tmp"}],
        [{"name": ".a", "path": "/tmp"}],
        [{"name": "favicon.ico", "path": "/tmp"}],
        [{"name": "a", "path": "/tmp"}, {"name": "a", "path": "/var"}],
        [{"name": "a"}],
        [{"path": "/tmp", "ignore": "x"}],
        "not a list",
    ],
)
def test_bad_roots(items):
    with pytest.raises(ConfigError):
        make_roots(items)


def test_names_made_up_from_folders_get_numbers(tmp_path):
    roots = make_roots([str(tmp_path / "a" / "notes"), str(tmp_path / "b" / "notes")])
    assert [r.name for r in roots] == ["notes", "notes-2"]


def test_command_line_roots_need_no_config(tmp_path):
    (tmp_path / "notes").mkdir()
    settings = Settings(tmp_path / "none.toml", make_roots([str(tmp_path / "notes")]))
    assert [r.name for r in settings.get().roots] == ["notes"]
    assert settings.get().port == 8780


def test_command_line_roots_keep_port(tmp_path):
    path = write(tmp_path, "port = 9000\n")
    settings = Settings(path, make_roots([str(tmp_path)]))
    assert (settings.get().port, len(settings.get().roots)) == (9000, 1)


def test_example_config_is_valid_toml(tmp_path):
    roots = make_roots([{"name": 'odd "name"', "path": str(tmp_path / 'with "quotes"')}])
    data = tomllib.loads(example_config(roots))
    assert data["roots"] == [{"name": 'odd "name"', "path": str(tmp_path / 'with "quotes"')}]
    assert tomllib.loads(example_config())["roots"][0]["name"] == "notes"


def test_default_config_path(monkeypatch, tmp_path):
    monkeypatch.delenv("KURA_CONFIG", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    assert default_config_path() == tmp_path / "kura" / "config.toml"
    monkeypatch.setenv("KURA_CONFIG", str(tmp_path / "x.toml"))
    assert default_config_path() == tmp_path / "x.toml"


def test_root_find(tmp_path):
    (tmp_path / "a").mkdir()
    (tmp_path / "a" / "b.md").write_text("x")
    (tmp_path.parent / "outside.md").write_text("x")
    (tmp_path / "link.md").symlink_to(tmp_path.parent / "outside.md")
    root = Root("r", tmp_path.resolve())
    assert root.find("a/b.md") == (tmp_path / "a" / "b.md").resolve()
    assert root.find("../outside.md") is None
    assert root.find("a/.hidden") is None
    assert root.find("link.md") is None  # a symlink that points outside the root


def test_walk_lists_only_files_that_can_be_opened(tmp_path):
    (tmp_path / "a.md").write_text("x")
    (tmp_path / "inside.md").symlink_to(tmp_path / "a.md")
    (tmp_path.parent / "outside2.md").write_text("x")
    (tmp_path / "outside.md").symlink_to(tmp_path.parent / "outside2.md")
    root = Root("r", tmp_path.resolve())
    assert [rel for _, rel in root.walk()] == ["a.md", "inside.md"]  # find refuses outside.md, so walk skips it
