"""Install the kura skill (the .mdk writing guide in skills/kura) for coding agents.

Claude Code reads user skills from ~/.claude/skills (or $CLAUDE_CONFIG_DIR/skills). Codex reads them from
~/.agents/skills, the folder that agents share. Each install puts the skill in <skills>/kura.

The skill is always copied, links resolved, so it works on its own: examples/catalog.mdk in it is a link to the
repository's examples/ and arrives as a file. From a source checkout (an editable install, or running in the
repository) the copy comes from skills/kura, otherwise from the package (kura/assets/skill). Run the install again
after editing the skill or upgrading kura.
"""

import os
import re
import shutil
from dataclasses import dataclass
from pathlib import Path

from .config import tilde

NAME = "kura"
PACKAGE = Path(__file__).resolve().parent
SKILL_NAME_RE = re.compile(r"\A---\n(?:.*\n)*?name:\s*[\"']?kura[\"']?\s*\n(?:.*\n)*?---\n")


class SkillError(Exception):
    pass


@dataclass(frozen=True)
class Agent:
    name: str
    home: Path  # the agent's own folder: if it exists, the agent is installed
    skills: Path  # where the agent reads user skills from

    @property
    def dest(self) -> Path:
        return self.skills / NAME

    def present(self) -> bool:
        return self.home.is_dir() or self.skills.is_dir()


def agents() -> dict[str, Agent]:
    home = Path.home()
    claude = Path(os.environ.get("CLAUDE_CONFIG_DIR") or home / ".claude")
    codex = Path(os.environ.get("CODEX_HOME") or home / ".codex")
    return {
        "claude": Agent("claude", claude, claude / "skills"),
        "codex": Agent("codex", codex, home / ".agents" / "skills"),
    }


def source() -> Path:
    """The skill folder to copy: skills/kura in a source checkout, else the copy in the package."""
    checkout = PACKAGE.parents[1] / "skills" / NAME
    if (checkout / "SKILL.md").is_file():
        return checkout
    packaged = PACKAGE / "assets" / "skill"
    if (packaged / "SKILL.md").is_file():
        return packaged
    raise SkillError(f"the skill is missing from this installation (looked in {tilde(checkout)} and {tilde(packaged)})")


def is_kura(path: Path) -> bool:
    """Whether path holds the kura skill: its SKILL.md says `name: kura`."""
    try:
        head = (path / "SKILL.md").read_text(encoding="utf-8")[:2000]
    except OSError:
        return False
    return bool(SKILL_NAME_RE.match(head))


def replaceable(path: Path) -> bool:
    """Whether kura may remove path: the kura skill (or a link to it), or a broken link (removing a link loses nothing).

    Earlier versions of kura linked the skill instead of copying it; those links are replaced too.
    """
    return is_kura(path) or (path.is_symlink() and not path.exists())


def remove(path: Path) -> None:
    if path.is_symlink() or not path.is_dir():
        path.unlink()
    else:
        shutil.rmtree(path)


def pick(names: list[str]) -> list[Agent]:
    """The agents named, else every agent installed on this machine."""
    table = agents()
    if names:
        return [table[n] for n in names]
    found = [a for a in table.values() if a.present()]
    if not found:
        raise SkillError(
            f"found neither Claude Code ({tilde(table['claude'].home)}) nor Codex ({tilde(table['codex'].home)}); "
            "name one with --claude or --codex"
        )
    return found


def install(names: list[str], force: bool = False) -> list[str]:
    """Copy the skill into each agent's skill folder and return one line per agent.

    An earlier kura skill there is replaced. Anything else of the same name is left alone unless force is set.
    Every destination is checked before anything is written, so a refusal changes nothing.
    """
    src = source()
    targets = pick(names)
    for a in targets:
        taken = a.dest.exists() or a.dest.is_symlink()
        if taken and not (force or replaceable(a.dest)):
            raise SkillError(f"{tilde(a.dest)} exists and is not the kura skill (--force replaces it)")
    lines = []
    for a in targets:
        if a.dest.exists() or a.dest.is_symlink():
            remove(a.dest)
        a.skills.mkdir(parents=True, exist_ok=True)
        # symlinks=False (the default) copies what links point to, so the copy holds no links.
        shutil.copytree(src, a.dest, ignore=shutil.ignore_patterns("__pycache__", ".DS_Store"))
        lines.append(f"{a.name}: copied {tilde(src)} to {tilde(a.dest)}")
    return lines


def uninstall(names: list[str]) -> list[str]:
    """Remove the kura skill from each agent (default: every agent that has it). Other folders are left alone."""
    table = agents()
    targets = [table[n] for n in names] if names else list(table.values())
    lines = []
    for a in targets:
        if not (a.dest.exists() or a.dest.is_symlink()):
            if names:
                lines.append(f"{a.name}: not installed ({tilde(a.dest)})")
            continue
        if not replaceable(a.dest):
            raise SkillError(f"{tilde(a.dest)} is not the kura skill; left it alone")
        remove(a.dest)
        lines.append(f"{a.name}: removed {tilde(a.dest)}")
    return lines or ["the kura skill is not installed"]
