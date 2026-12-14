import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from herdr_gigacode import STATES


class InstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name) / "developer's home"
        self.profile = self.home / "desktop"
        self.settings = self.home / "cli" / "settings.json"
        self.programs = self.profile / "programs.json"
        self.settings.parent.mkdir(parents=True)
        self.profile.mkdir()
        self.env = dict(PATH=os.environ["PATH"], HOME=str(self.home),
                        HERDR_APP_HOME=str(self.profile), GIGACODE_HOME=str(self.settings.parent))

    def install(self, *args, check=True):
        return subprocess.run(
            [sys.executable, str(Path(__file__).with_name("install.py").resolve()), *args],
            cwd=self.home, env=self.env, capture_output=True, text=True, check=check,
        )

    def test_standalone_install_survives_removing_sources(self):
        root = Path(__file__).resolve().parent
        entry = json.loads((root / "programs.json").read_text())["programs"]["gigacode"]
        icon = Path(entry["icon"])
        self.assertFalse(icon.is_absolute())
        self.assertNotIn("..", icon.parts)
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory)
            for relative in ("programs.json", "herdr_gigacode.py", "install.py", icon):
                target = package / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(root / relative, target)
            env = {"HOME": str(self.home), "PATH": os.environ["PATH"]}
            subprocess.run([sys.executable, str(package / "install.py")], cwd=self.home,
                           env=env, capture_output=True, check=True)

        profile = self.home / ".config" / "herdr-app"
        installed = json.loads((profile / "programs.json").read_text())["programs"]["gigacode"]
        self.assertEqual(installed, entry)
        self.assertEqual((profile / installed["icon"]).read_bytes(), (root / icon).read_bytes())
        settings = json.loads((self.home / ".gigacode" / "settings.json").read_text())
        command = settings["hooks"]["SessionStart"][0]["hooks"][0]["command"]
        subprocess.run(shlex.split(command), cwd=self.home, env=env, check=True,
                       input=b'{"hook_event_name":"SessionStart"}', capture_output=True)

    def test_upgrade_uses_color_and_preserves_custom_icon(self):
        original = {"icon": "assets/herdr-gigacode/gigacode.svg", "tint": True,
                    "tile": "#087B63", "run": ["custom"]}
        self.programs.write_text(json.dumps({"programs": {"gigacode": original}}))
        self.install("--desktop-only")
        entry = json.loads(self.programs.read_text())["programs"]["gigacode"]
        self.assertIs(entry["tint"], False)
        self.assertEqual(entry["tile"], "#FFFFFF")
        self.assertEqual(entry["run"], ["custom"])
        self.assertIn("linearGradient", (self.profile / entry["icon"]).read_text())
        self.assertIn("up to date", self.install("--desktop-only").stdout)

        original["icon"] = "my-icons/custom.svg"
        self.programs.write_text(json.dumps({"programs": {"gigacode": original}}))
        self.install("--desktop-only")
        custom = json.loads(self.programs.read_text())["programs"]["gigacode"]
        for key, value in original.items():
            self.assertEqual(custom[key], value)

    def test_launcher_follows_path_without_reinstalling(self):
        paths = []
        for label in ("first", "second"):
            folder = self.home / label
            folder.mkdir()
            cli = folder / "gigacode"
            cli.write_text(f'#!/bin/sh\ntest "$#" -eq 0 || exit 1\necho {label}\n')
            cli.chmod(0o755)
            paths.append(str(folder))
        self.env["PATH"] = os.pathsep.join([*paths, os.environ["PATH"]])
        self.install()
        run = json.loads(self.programs.read_text())["programs"]["gigacode"]["run"]
        self.assertEqual(subprocess.check_output(run, env=self.env, text=True), "first\n")
        self.env["PATH"] = os.pathsep.join([*reversed(paths), os.environ["PATH"]])
        self.assertEqual(subprocess.check_output(run, env=self.env, text=True), "second\n")

    def test_upgrade_removes_only_our_old_default_timeout(self):
        self.install()
        config = json.loads(self.settings.read_text())
        hooks = config["hooks"]
        for groups in hooks.values():
            self.assertNotIn("timeout", groups[0]["hooks"][0])
        hooks["Stop"][0]["hooks"][0]["timeout"] = 3
        custom = {"type": "command", "name": "other", "command": "true", "timeout": 3}
        hooks["Stop"][0]["hooks"].append(custom)
        hooks["SessionStart"][0]["hooks"][0]["timeout"] = 7
        self.settings.write_text(json.dumps(config))
        self.install()
        updated = json.loads(self.settings.read_text())["hooks"]
        self.assertNotIn("timeout", updated["Stop"][0]["hooks"][0])
        self.assertEqual(updated["Stop"][0]["hooks"][1], custom)
        self.assertEqual(updated["SessionStart"][0]["hooks"][0]["timeout"], 7)
        self.assertIn("up to date", self.install().stdout)

    def test_merge_backup_and_repeat(self):
        old = {"name": "existing", "type": "command", "command": "true"}
        existing = {"model": {"name": "test"}, "hooks": {"Stop": [{"hooks": [old]}]}}
        original = json.dumps(existing)
        self.settings.write_text(original)
        self.programs.write_text('{"programs":{"gigacode":{"run":["custom"]},"other":{}}}')
        self.install("--dry-run")
        self.assertEqual(self.settings.read_text(), original)
        self.assertFalse((self.profile / "assets").exists())

        self.install()
        programs = json.loads(self.programs.read_text())["programs"]
        self.assertIn("other", programs)
        self.assertEqual(programs["gigacode"]["run"], ["custom"])
        self.assertTrue((self.profile / programs["gigacode"]["icon"]).is_file())
        config = json.loads(self.settings.read_text())
        self.assertEqual(config["model"], existing["model"])
        self.assertEqual(config["hooks"]["Stop"][0]["hooks"], [old])
        self.assertEqual(set(config["hooks"]), set(STATES))
        for groups in config["hooks"].values():
            hook, = groups[-1]["hooks"]
            self.assertEqual(hook["name"], "herdr-gigacode")
            self.assertTrue(Path(shlex.split(hook["command"])[-1]).is_file())
        self.assertIn("up to date", self.install().stdout)
        backup, = self.settings.parent.glob("herdr-gigacode-backup-*/settings.json")
        self.assertEqual(backup.read_text(), original)

    def test_invalid_settings_change_nothing(self):
        for broken in ("{", "[]", '{"hooks":{"SessionStart":{}}}'):
            self.settings.write_text(broken)
            result = self.install(check=False)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(str(self.settings), result.stderr)
            self.assertEqual(self.settings.read_text(), broken)
            self.assertFalse(self.programs.exists())

    def test_split_install(self):
        self.install("--desktop-only")
        self.assertFalse(self.settings.exists())
        first = self.programs.read_bytes()
        self.assertEqual(json.loads(first)["programs"]["gigacode"]["run"], ["gigacode"])
        self.install("--hooks-only")
        self.assertEqual(first, self.programs.read_bytes())
        command = json.loads(self.settings.read_text())["hooks"]["Stop"][0]["hooks"][0]["command"]
        result = subprocess.run(["/bin/sh", "-c", command], input='{"hook_event_name":"Stop"}',
                                env=self.env, capture_output=True, text=True, check=True)
        self.assertEqual((result.stdout, result.stderr), ("", ""))


if __name__ == "__main__":
    unittest.main()
