from pathlib import Path

import pytest

from kura import cli, skill

REPO_SKILL = Path(__file__).resolve().parents[1] / "skills" / "kura"


@pytest.fixture
def home(tmp_path, monkeypatch):
    """An empty home folder: no Claude Code, no Codex."""
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    monkeypatch.delenv("CODEX_HOME", raising=False)
    return tmp_path


def no_links(folder: Path) -> bool:
    return not folder.is_symlink() and not any(p.is_symlink() for p in folder.rglob("*"))


def test_refuses_when_no_agent_is_found(home):
    with pytest.raises(skill.SkillError, match="--claude or --codex"):
        skill.install([])


def test_copies_into_the_agents_found(home):
    (home / ".claude").mkdir()
    lines = skill.install([])
    dest = home / ".claude" / "skills" / "kura"
    assert lines == [f"claude: copied {skill.tilde(REPO_SKILL)} to ~/.claude/skills/kura"]
    assert not (home / ".agents").exists()  # Codex is not installed here
    # The catalog is a link in the repository; the skill gets the file itself.
    assert (
        no_links(dest)
        and (dest / "examples" / "catalog.mdk").read_bytes()
        == (REPO_SKILL.parents[1] / "examples" / "catalog.mdk").read_bytes()
    )


def test_codex_reads_the_shared_agents_folder(home):
    assert cli.main(["skill", "install", "--codex"]) == 0
    assert (home / ".agents" / "skills" / "kura" / "SKILL.md").is_file()


def test_honors_claude_config_dir(home, monkeypatch):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(home / "cc"))
    skill.install(["claude"])
    assert (home / "cc" / "skills" / "kura" / "SKILL.md").is_file()


def test_installing_again_replaces_the_copy(home):
    skill.install(["claude"])
    dest = home / ".claude" / "skills" / "kura"
    (dest / "SKILL.md").write_text((dest / "SKILL.md").read_text() + "\nold copy\n")
    (dest / "stale.txt").write_text("x")
    skill.install(["claude"])  # an earlier kura skill is replaced without --force
    assert "old copy" not in (dest / "SKILL.md").read_text() and not (dest / "stale.txt").exists()


def test_replaces_a_link_left_by_an_earlier_kura(home):
    dest = home / ".claude" / "skills" / "kura"
    dest.parent.mkdir(parents=True)
    dest.symlink_to(REPO_SKILL, target_is_directory=True)
    skill.install(["claude"])
    assert no_links(dest)
    assert REPO_SKILL.joinpath("SKILL.md").is_file()  # removing the link kept the skill itself


def test_replaces_a_broken_link(home):
    dest = home / ".claude" / "skills" / "kura"
    dest.parent.mkdir(parents=True)
    dest.symlink_to(home / "moved-away")
    skill.install(["claude"])
    assert no_links(dest) and (dest / "SKILL.md").is_file()


def test_installs_the_packaged_copy_outside_a_checkout(home, tmp_path, monkeypatch):
    package = tmp_path / "site-packages" / "kura"
    (package / "assets" / "skill").mkdir(parents=True)
    (package / "assets" / "skill" / "SKILL.md").write_text("---\nname: kura\ndescription: x\n---\n")
    monkeypatch.setattr(skill, "PACKAGE", package)
    assert skill.install(["codex"]) == [
        f"codex: copied {skill.tilde(package / 'assets' / 'skill')} to ~/.agents/skills/kura"
    ]
    assert (home / ".agents" / "skills" / "kura" / "SKILL.md").is_file()


def test_leaves_other_folders_alone_unless_forced(home):
    (home / ".claude").mkdir()
    other = home / ".agents" / "skills" / "kura"
    other.mkdir(parents=True)
    (other / "SKILL.md").write_text("---\nname: something-else\n---\n")
    with pytest.raises(skill.SkillError, match="not the kura skill"):
        skill.install(["claude", "codex"])
    assert not (home / ".claude" / "skills").exists()  # a refusal changes nothing
    with pytest.raises(skill.SkillError, match="left it alone"):
        skill.uninstall(["codex"])
    skill.install(["claude", "codex"], force=True)
    assert skill.is_kura(other)


def test_uninstall(home, capsys):
    skill.install(["claude", "codex"])
    assert cli.main(["skill", "uninstall"]) == 0
    assert capsys.readouterr().out.splitlines() == [
        "claude: removed ~/.claude/skills/kura",
        "codex: removed ~/.agents/skills/kura",
    ]
    assert REPO_SKILL.joinpath("SKILL.md").is_file()
    assert skill.uninstall([]) == ["the kura skill is not installed"]
    assert skill.uninstall(["codex"]) == ["codex: not installed (~/.agents/skills/kura)"]


def test_the_skill_links_to_the_catalog_in_examples():
    # One file in the repository: examples/catalog.mdk. The skill's copy is a link to it.
    link = REPO_SKILL / "examples" / "catalog.mdk"
    assert link.is_symlink() and link.resolve() == REPO_SKILL.parents[1] / "examples" / "catalog.mdk"


def test_the_shipped_skill_is_named_kura():
    assert skill.is_kura(REPO_SKILL)
