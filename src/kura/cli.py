"""The `kura` command."""

import argparse
import sys
import threading
import webbrowser
from collections import Counter
from pathlib import Path

from . import __version__, build, index, mdk, service, skill, urls
from .config import (
    Config,
    ConfigError,
    Root,
    Settings,
    default_config_path,
    example_config,
    load_config,
    make_roots,
    tilde,
)
from .index import PAGE_KINDS
from .server import Server

DESCRIPTION = """\
kura serves the notes in your folders — Markdown (.md), reports (.mdk) and HTML — on
http://127.0.0.1:8780/, one folder tree for all of them.

  kura serve                  serve the roots in the config file
  kura serve ~/notes ~/work   serve these folders (or just: kura ~/notes ~/work)
  kura init ~/notes ~/work    write a config file with these folders
"""
COMMANDS = ("serve", "build", "check", "init", "export", "lint", "extract", "service", "skill")


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv:
        parser().print_help()
        return 0
    # Anything that is not a command is for `serve`: `kura ~/notes` means `kura serve ~/notes`.
    if argv[0] not in (*COMMANDS, "-h", "--help", "--version"):
        argv.insert(0, "serve")
    args = parser().parse_args(argv)
    try:
        return args.func(args)
    except (ConfigError, service.ServiceError, skill.SkillError) as e:
        print(f"kura: {e}", file=sys.stderr)
        return 2
    except (FileNotFoundError, IsADirectoryError, PermissionError) as e:
        print(f"kura: {e.strerror}: {e.filename}", file=sys.stderr)
        return 2


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        prog="kura", description=DESCRIPTION, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--version", action="version", version=f"kura {__version__}")
    sub = ap.add_subparsers(dest="command", metavar="COMMAND")

    def config_arg(p: argparse.ArgumentParser) -> None:
        p.add_argument(
            "--config", type=Path, help=f"config file (default: $KURA_CONFIG or {tilde(default_config_path())})"
        )

    p = sub.add_parser("serve", help="serve the roots (kura ROOT... is short for kura serve ROOT...)")
    p.add_argument("roots", nargs="*", type=Path, help="folders to serve instead of the roots in the config")
    config_arg(p)
    p.add_argument("--host", default="127.0.0.1", help="address to listen on (default: 127.0.0.1, this machine only)")
    p.add_argument("--port", type=int, help="port (default: port in the config, else 8780)")
    p.add_argument("--open", action="store_true", help="open the index in a browser")
    p.set_defaults(func=cmd_serve)

    p = sub.add_parser(
        "build",
        help="write the roots as a static site (GitHub Pages)",
        description="Write the pages kura serve shows as static files, for GitHub Pages or any web server. "
        "Everything in the roots is published: build only what may be public.",
    )
    p.add_argument("roots", nargs="*", type=Path, help="folders to build instead of the roots in the config")
    p.add_argument("-o", "--out", type=Path, default=Path("site"), help="output folder (default: ./site)")
    p.add_argument(
        "--base",
        type=urls.normalize_base,
        default="/",
        help="URL path the site is served at, e.g. /<repo>/ for a GitHub Pages project site",
    )
    config_arg(p)
    p.set_defaults(func=cmd_build)

    p = sub.add_parser("check", help="check the config and count the files in each root")
    config_arg(p)
    p.set_defaults(func=cmd_check)

    p = sub.add_parser("init", help="write a config file")
    p.add_argument("roots", nargs="*", type=Path, help="folders to put in it")
    config_arg(p)
    p.add_argument("--force", action="store_true", help="overwrite an existing config file")
    p.set_defaults(func=cmd_init)

    p = sub.add_parser("export", help="write an .mdk report as one self-contained HTML file")
    p.add_argument("src", type=Path, help="the .mdk file")
    p.add_argument("-o", "--out", type=Path, help="output file (default: next to src, with .html)")
    p.add_argument("--embed", action="store_true", help="put relative images and audio inside the HTML")
    p.add_argument("--open", action="store_true", help="open the result in a browser")
    p.set_defaults(func=cmd_export)

    p = sub.add_parser("lint", help="check .mdk reports without writing anything")
    p.add_argument("src", nargs="+", type=Path, help=".mdk files")
    p.set_defaults(func=cmd_lint)

    p = sub.add_parser("extract", help="recover the .mdk source embedded in an exported report")
    p.add_argument("src", type=Path, help="an HTML file written by kura export")
    p.add_argument("-o", "--out", type=Path, help="output file (default: standard output)")
    p.set_defaults(func=cmd_extract)

    p = sub.add_parser("service", help="keep kura running in the background (macOS launchd)")
    p.add_argument("action", choices=("install", "uninstall", "restart", "status", "logs"))
    config_arg(p)
    p.set_defaults(func=cmd_service)

    p = sub.add_parser(
        "skill",
        help="install the .mdk writing guide as a skill for Claude Code or Codex",
        description="Copy the kura skill into ~/.claude/skills (Claude Code) and ~/.agents/skills (Codex). "
        "With neither --claude nor --codex: every one of them found on this machine. "
        "Run it again after editing the skill or upgrading kura.",
    )
    p.add_argument("action", choices=("install", "uninstall"))
    p.add_argument("--claude", action="store_true", help="Claude Code only")
    p.add_argument("--codex", action="store_true", help="Codex only")
    p.add_argument("--force", action="store_true", help="replace a folder named kura that is not the kura skill")
    p.set_defaults(func=cmd_skill)
    return ap


# ---------------------------------------------------------------- serving


def folder_roots(folders: list[Path]) -> tuple[Root, ...]:
    """Roots for the folders named on the command line (none if none are named)."""
    not_dirs = [str(r) for r in folders if not r.is_dir()]
    if not_dirs:
        raise ConfigError(f"not a folder: {', '.join(not_dirs)}")
    return make_roots([str(r) for r in folders])


def cmd_serve(args: argparse.Namespace) -> int:
    path = args.config or default_config_path()
    roots = folder_roots(args.roots)
    if not roots and not path.exists():
        print(
            f"kura: no config file at {tilde(path)}.\n"
            "  Serve folders directly:  kura serve ~/notes ~/reports\n"
            "  Or write a config:       kura init ~/notes ~/reports",
            file=sys.stderr,
        )
        return 2
    settings = Settings(path, roots)
    cfg = settings.get()
    port = args.port or cfg.port
    try:
        server = Server(settings, args.host, port)
    except OSError as e:
        print(f"kura: cannot listen on {args.host}:{port}: {e}", file=sys.stderr)
        return 1
    host = f"[{args.host}]" if ":" in args.host else args.host
    url = f"http://{host}:{port}/"
    print(f"kura {__version__}: serving on {url}", flush=True)
    for r in cfg.roots:
        print(f"  {r.name:<16} {r.path}{'' if r.path.is_dir() else '  (not found)'}", flush=True)
    # Read every file once in the background, so the first index and search do not wait for it.
    threading.Thread(target=index.warm, args=(cfg,), name="kura-warm", daemon=True).start()
    if args.open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nkura: stopped", file=sys.stderr)
    finally:
        server.server_close()
    return 0


def cmd_build(args: argparse.Namespace) -> int:
    roots = folder_roots(args.roots)
    cfg = Config(roots) if roots else load_config(args.config or default_config_path())
    result = build.build(cfg, args.out, args.base)
    for problem in result.problems:
        print(f"! {problem}", file=sys.stderr)
    print(f"✓ {args.out}: {result.pages} pages, {result.files} files, served at {args.base}")
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    """Print the config and file counts. Exits with 1 if a root is missing."""
    cfg = load_config(args.config or default_config_path())
    print(f"config  {cfg.source}")
    print(f"url     http://127.0.0.1:{cfg.port}/")
    ok = True
    for r in cfg.roots:
        if r.path.is_dir():
            n = Counter(PAGE_KINDS[p.suffix.lower()] for p, _ in r.walk() if p.suffix.lower() in PAGE_KINDS)
            print(f"  ✓ {r.name:<16} {tilde(r.path)}  (md {n['md']}, mdk {n['mdk']}, html {n['html']})")
        else:
            ok = False
            print(f"  ✗ {r.name:<16} {tilde(r.path)}  not found")
    return 0 if ok else 1


def cmd_init(args: argparse.Namespace) -> int:
    path = args.config or default_config_path()
    if path.exists() and not args.force:
        raise ConfigError(f"{path} already exists (--force overwrites it)")
    roots = make_roots([str(r) for r in args.roots]) if args.roots else ()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(example_config(roots), encoding="utf-8")
    print(f"wrote {path}")
    return 0


def cmd_service(args: argparse.Namespace) -> int:
    if args.action == "logs":
        service.logs()
        return 0
    if args.action == "uninstall":
        print(service.uninstall())
        return 0
    if args.action == "restart":
        print(service.restart())
        return 0
    cfg = load_config((args.config or default_config_path()).resolve())
    print(service.install(cfg) if args.action == "install" else service.status(cfg))
    return 0


def cmd_skill(args: argparse.Namespace) -> int:
    names = [n for n in ("claude", "codex") if getattr(args, n)]
    lines = skill.install(names, args.force) if args.action == "install" else skill.uninstall(names)
    print("\n".join(lines))
    return 0


# ---------------------------------------------------------------- .mdk reports


def print_errors(src: Path, report: mdk.Report) -> None:
    for line, message in report.errors:
        print(f"{src}:{line or '?'}: {message}", file=sys.stderr)


def cmd_export(args: argparse.Namespace) -> int:
    out = args.out or args.src.with_suffix(".html")
    page, report = mdk.render(args.src, out.parent if args.embed else None)
    if report.errors:
        print_errors(args.src, report)
        print(f"✗ {len(report.errors)} problem(s). Fix them and run again (nothing was written)", file=sys.stderr)
        return 1
    out.write_text(page, encoding="utf-8")
    print(f"✓ {out}")
    if args.open:
        webbrowser.open(out.resolve().as_uri())
    return 0


def cmd_lint(args: argparse.Namespace) -> int:
    failed = 0
    for src in args.src:
        _, report = mdk.render(src)
        if report.errors:
            failed += 1
            print_errors(src, report)
        else:
            print(f"✓ {src}")
    return 1 if failed else 0


def cmd_extract(args: argparse.Namespace) -> int:
    text = mdk.extract_source(args.src.read_text(encoding="utf-8"))
    if text is None:
        print(f"✗ {args.src} has no embedded source (it was not written by kura export)", file=sys.stderr)
        return 1
    if args.out:
        args.out.write_text(text, encoding="utf-8")
        print(f"✓ {args.out}")
    else:
        sys.stdout.write(text)
    return 0
