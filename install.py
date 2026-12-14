"""Add the GigaCode launcher and agent status hooks to Herdr."""

import argparse
import json
import os
import shlex
import shutil
import stat
import sys
import tempfile
from pathlib import Path

from herdr_gigacode import STATES


ROOT = Path(__file__).resolve().parent
NAME = "herdr-gigacode"


def load(path):
    if not path.exists():
        return {}
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as error:
        raise ValueError(f"Invalid JSON in {path}: {error}") from error
    if not isinstance(value, dict):
        raise ValueError(f"Expected a JSON object in {path}")
    return value


def encode(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def launcher_files():
    # Herdr checks run[0] in each machine's PATH. Keep direct launches working
    # when the user bin directory isn't on PATH or the name is already taken.
    directory = Path.home() / ".local" / "bin"
    if os.name != "posix" or not shutil.which("gigacode"):
        return {}
    if directory not in map(Path, os.get_exec_path()):
        print(f"Note: {directory} is not on PATH. Keeping direct launch.", file=sys.stderr)
        return {}
    target = directory / NAME
    existing = shutil.which(NAME)
    conflict = target.is_symlink() or (existing and Path(existing) != target)
    if not conflict and target.exists():
        marker = b"#!/usr/bin/env sh\n# Managed by herdr-gigacode.\n"
        conflict = not target.is_file() or not target.read_bytes().startswith(marker)
    if conflict:
        print(f"Warning: {NAME} is already in use. Keeping direct launch.", file=sys.stderr)
        return {}
    return {target: (ROOT / NAME).read_bytes()}


def mod_files(profile):
    """Install the palette launcher without overwriting another mod or local edits."""
    source = ROOT / "mods" / NAME
    target = profile / "mods" / NAME
    files = {target / name: (source / name).read_bytes() for name in ("mod.json", "main.js")}
    if target.is_symlink() or target.exists():
        if target.is_symlink() or not all(
            p.is_file() and not p.is_symlink() and p.read_bytes() == data for p, data in files.items()
        ):
            print(f"Warning: keeping existing {target}. Install the palette mod under a free name.", file=sys.stderr)
        return {}
    return files


def desktop_files(profile):
    path = profile / "programs.json"
    config = load(path)
    programs = config.setdefault("programs", {})
    if not isinstance(programs, dict) or not isinstance(programs.get("gigacode", {}), dict):
        raise ValueError(f"Expected objects for programs and programs.gigacode in {path}")
    defaults = load(ROOT / "programs.json")["programs"]["gigacode"]
    entry = programs.setdefault("gigacode", {})
    for key, value in defaults.items():
        entry.setdefault(key, value)
    launcher = {}
    if entry["run"] in (defaults["run"], [NAME]):
        aliases = entry.get("match", [])
        if not isinstance(aliases, list):
            raise ValueError(f"Expected a list for programs.gigacode.match in {path}")
        launcher = launcher_files()
        if launcher:
            entry["run"] = [NAME]
            if NAME not in aliases:
                entry["match"] = [*aliases, NAME]
        elif entry["run"] == [NAME]:
            entry["run"] = defaults["run"]
            if NAME in aliases:
                aliases.remove(NAME)
                if not aliases:
                    del entry["match"]
    # Migrate the old monochrome icon without changing a custom icon's styling.
    if entry["icon"] == defaults["icon"]:
        entry["tint"] = defaults["tint"]
        if entry["tile"] == "#087B63":
            entry["tile"] = defaults["tile"]
    icon = Path(defaults["icon"])
    return {
        **launcher,
        profile / icon: (ROOT / icon).read_bytes(),
        path: encode(config),
        **mod_files(profile),
    }


def hook_files(home):
    path = home / "settings.json"
    config = load(path)
    if config.get("disableAllHooks"):
        print(f"Warning: disableAllHooks is set in {path}. Status hooks will not run.", file=sys.stderr)
    hooks = config.setdefault("hooks", {})
    if not isinstance(hooks, dict):
        raise ValueError(f"Expected a hooks object in {path}")
    script = home / "hooks" / "herdr_gigacode.py"
    command = f"python3 -I -S {shlex.quote(str(script))}"
    for name in STATES:
        groups = hooks.setdefault(name, [])
        if not isinstance(groups, list):
            raise ValueError(f"Expected a hook list for {name} in {path}")
        found = False
        for group in groups:
            if not isinstance(group, dict) or not isinstance(group.get("hooks"), list):
                raise ValueError(f"Expected a hooks list in each {name} group in {path}")
            for hook in group["hooks"]:
                if isinstance(hook, dict) and hook.get("name") == NAME and hook.get("type") == "command":
                    hook["command"] = command
                    # The old installer wrote 3 seconds. Some CLIs read it as 3 ms.
                    # Let each CLI supply its default and keep other user values.
                    if hook.get("timeout") == 3:
                        del hook["timeout"]
                    found = True
        if not found:
            groups.append({"hooks": [{"name": NAME, "type": "command", "command": command}]})
    return {script: (ROOT / script.name).read_bytes(), path: encode(config)}


def apply(files, dry_run):
    changes = {p: data for p, data in files.items()
               if not p.exists() or p.read_bytes() != data or (p.name == NAME and not os.access(p, os.X_OK))}
    if not changes:
        print("GigaCode integration is up to date.")
        return
    if dry_run:
        for path in changes:
            print(f"Would update {path}")
        return

    for path in changes:
        if path.exists():
            backup = Path(tempfile.mkdtemp(prefix="herdr-gigacode-backup-", dir=path.parent)) / path.name
            shutil.copy2(path, backup)
            print(f"Backup: {backup}")

    for path, data in changes.items():
        target = path.resolve()
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
            temp = Path(tmp.name)
        try:
            temp.write_bytes(data)
            if path.name == NAME:
                temp.chmod(0o700)
            elif target.exists():
                temp.chmod(stat.S_IMODE(target.stat().st_mode))
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)
        print(f"Updated {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--hooks-only", action="store_true", help="install hooks and the SSH launcher without Desktop files")
    mode.add_argument("--desktop-only", action="store_true", help="install the Desktop menu, palette launcher and icon without hooks")
    parser.add_argument("--dry-run", action="store_true", help="list changes without writing files")
    args = parser.parse_args()
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    profile = Path(os.environ.get("HERDR_APP_HOME") or config / "herdr-app").expanduser()
    home = Path(os.environ.get("GIGACODE_HOME") or os.environ.get("QWEN_HOME") or Path.home() / ".gigacode")
    files = launcher_files() if args.hooks_only else desktop_files(profile)
    if not args.desktop_only:
        if os.name != "posix":
            parser.error("Status hooks require macOS or Linux. Use --desktop-only for the launcher.")
        files.update(hook_files(home.expanduser().absolute()))
    apply(files, args.dry_run)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        sys.exit(f"Installation stopped: {error}")
