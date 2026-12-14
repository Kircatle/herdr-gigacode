"""Report GigaCode command hooks to Herdr. Never write hook output to stdout."""

import json
import os
import re
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path


STATES = {
    "SessionStart": "idle",
    "UserPromptSubmit": "working",
    "PermissionRequest": "blocked",
    "PostToolUse": "working",
    "PostToolUseFailure": "working",
    "Notification": None,
    "Stop": "done",
    "StopFailure": "error",
    "SessionEnd": "clear",
}


def event_state(event):
    if event.get("agent_id"):
        return None
    name = event.get("hook_event_name")
    if name == "Notification":
        return {
            "permission_prompt": "blocked",
            "elicitation_dialog": "blocked",
            "idle_prompt": "idle",
        }.get(event.get("notification_type"))
    if name == "SessionStart" and event.get("source") == "compact":
        return None
    if name == "SessionEnd" and event.get("reason") == "clear":
        return "idle"  # /clear starts a new conversation in the same terminal.
    if name == "PostToolUseFailure" and event.get("is_interrupt"):
        return "idle"
    return STATES.get(name)


def write_tty(path, data):
    try:
        fd = os.open(path, os.O_WRONLY | os.O_NOCTTY | os.O_NONBLOCK)
        try:
            return os.isatty(fd) and os.write(fd, data) == len(data)
        finally:
            os.close(fd)
    except OSError:
        return False


def report_core(state):
    fields = "state=clear" if state == "clear" else f"state={state}:app=gigacode"
    data = f"\x1b]7501;{fields}\x1b\\".encode("ascii")
    if write_tty("/dev/tty", data):
        return

    # A detached hook may have only pipes. Walk up to the CLI's controlling tty.
    pid = os.getppid()
    for _ in range(8):
        if pid <= 1:
            break
        row = subprocess.run(
            ["/bin/ps", "-p", str(pid), "-o", "ppid=,tty="],
            capture_output=True, text=True, timeout=0.3,
        ).stdout.split()
        if len(row) != 2:
            break
        parent, tty = row
        if re.fullmatch(r"ttys?\d+|pts/\d+", tty):
            write_tty("/dev/" + tty, data)
            break
        pid = int(parent)


def report_tui(state):
    command = "release-agent" if state == "clear" else "report-agent"
    args = [
        os.environ.get("HERDR_BIN_PATH") or "herdr",
        "pane", command, os.environ["HERDR_PANE_ID"],
        "--source", "gigacode", "--agent", "GigaCode",
    ]
    if state != "clear":
        # The TUI infers completion from working -> idle and has no error state.
        args += ["--state", {"done": "idle", "error": "blocked"}.get(state, state)]
    subprocess.run(
        args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, timeout=1, check=False,
    )


def publish(terminal, report, event, state):
    name = event["hook_event_name"]
    session = event.get("session_id")
    stamp = event.get("timestamp")  # GigaCode emits UTC ISO timestamps.
    idle_notice = name == "Notification" and state == "idle"
    try:
        # Notifications may run concurrently with Stop and the next turn.
        # Serialize the tty write too, keeping only the last state per terminal.
        path = Path(__file__).with_name("herdr-gigacode.sqlite3")
        with closing(sqlite3.connect(path, timeout=1)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS latest (
                terminal TEXT PRIMARY KEY, session TEXT, stamp TEXT, state TEXT)""")
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT session, stamp, state FROM latest WHERE terminal=?",
                             (terminal,)).fetchone()
            if row:
                previous, last_stamp, last_state = row
                if stamp and last_stamp and stamp < last_stamp:
                    return
                if name not in ("SessionStart", "UserPromptSubmit"):
                    if session and previous and session != previous:
                        return
                    if last_state == "clear" and name != "SessionEnd":
                        return
                # An interrupt can emit only idle_prompt. After a normal stop
                # the same notification must not dismiss Done or Error.
                if idle_notice and last_state not in ("working", "blocked"):
                    return
            elif idle_notice:
                return
            db.execute("INSERT OR REPLACE INTO latest VALUES (?, ?, ?, ?)",
                       (terminal, session, stamp, state))
            report(state)
    except sqlite3.Error:
        if not idle_notice:
            report(state)


def main():
    core = os.environ.get("HC_TERMINAL_ID")
    pane = os.environ.get("HERDR_PANE_ID")
    if core:
        server = os.environ.get("HC_TERMINAL_SOCKET") or os.environ.get("HC_SESSION", "")
        terminal, report = f"hc:{server}:{core}", report_core
    elif pane and os.environ.get("HERDR_SOCKET_PATH"):
        terminal, report = f"tui:{os.environ['HERDR_SOCKET_PATH']}:{pane}", report_tui
    else:
        return
    event = json.load(sys.stdin)
    if isinstance(event, dict):
        state = event_state(event)
        if state:
            publish(terminal, report, event, state)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        pass  # A status hook must never block a GigaCode operation.
