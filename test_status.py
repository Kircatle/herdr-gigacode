import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import call, patch

import herdr_gigacode as hook


class StatusTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.start(patch.object(hook, "__file__", str(Path(tmp.name) / "hook.py")))
        self.start(patch.dict(os.environ, {"HC_TERMINAL_ID": "1"}, clear=True))
        self.tty = self.start(patch.object(hook, "write_tty", return_value=True))
        self.run = self.start(patch.object(hook.subprocess, "run"))

    def start(self, patcher):
        self.addCleanup(patcher.stop)
        return patcher.start()

    def emit(self, event, session="a", **fields):
        payload = dict(hook_event_name=event, session_id=session, **fields)
        with patch("sys.stdin", io.StringIO(json.dumps(payload))):
            hook.main()

    def idle(self, **fields):
        self.emit("Notification", notification_type="idle_prompt", **fields)

    def assert_core(self, *states):
        expected = []
        for state in states:
            suffix = "" if state == "clear" else ":app=gigacode"
            data = f"\x1b]7501;state={state}{suffix}\x1b\\".encode("ascii")
            expected.append(call("/dev/tty", data))
        self.assertEqual(self.tty.call_args_list, expected)
        self.run.assert_not_called()

    def test_core_lifecycle(self):
        self.emit("SessionStart")
        self.emit("UserPromptSubmit")
        self.emit("SessionStart", source="compact")
        self.emit("Stop", agent_id="child")
        self.emit("PermissionRequest")
        self.emit("PostToolUse")
        self.emit("Stop")
        self.idle()
        self.emit("SessionEnd")
        self.idle()
        self.assert_core("idle", "working", "blocked", "working", "done", "clear")

    def test_interrupt_without_stop_and_late_idle(self):
        self.idle()
        self.emit("UserPromptSubmit", timestamp="2026-01-01T00:00:03.000Z")
        self.idle(timestamp="2026-01-01T00:00:02.000Z")
        self.assert_core("working")
        self.emit("Notification", notification_type="permission_prompt")
        self.idle()
        self.emit("UserPromptSubmit")
        self.emit("PostToolUseFailure", is_interrupt=True)
        self.emit("StopFailure")
        self.idle()
        self.assert_core("working", "blocked", "idle", "working", "idle", "error")

    def test_session_change_and_independent_terminals(self):
        self.emit("UserPromptSubmit")
        with patch.dict(os.environ, HC_TERMINAL_ID="2"):
            self.emit("SessionStart", "b")
            self.emit("SessionEnd", "b", reason="clear")
            self.emit("SessionStart", "c")
            self.emit("SessionEnd", "b")
        self.idle()
        self.assert_core("working", "idle", "idle", "idle", "idle")

    def test_classic_tui(self):
        with patch.dict(os.environ, HERDR_SOCKET_PATH="/s", HERDR_PANE_ID="7",
                        HERDR_BIN_PATH="/bin/herdr", clear=True):
            for name in ("UserPromptSubmit", "Stop", "StopFailure", "SessionEnd"):
                self.emit(name)
        base = ["/bin/herdr", "pane", "report-agent", "7", "--source", "gigacode",
                "--agent", "GigaCode"]
        expected = [base + ["--state", s] for s in ("working", "idle", "blocked")]
        expected.append(base[:2] + ["release-agent"] + base[3:])
        self.assertEqual([c.args[0] for c in self.run.call_args_list], expected)
        self.tty.assert_not_called()

    def test_quiet_outside_herdr(self):
        output = io.StringIO()
        with patch.dict(os.environ, clear=True), redirect_stdout(output), redirect_stderr(output):
            self.emit("UserPromptSubmit")
        self.assertEqual(output.getvalue(), "")
        self.assert_core()


if __name__ == "__main__":
    unittest.main()
