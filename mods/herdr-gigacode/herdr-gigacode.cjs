"use strict";

// GigaCode command hook. Keep stdout and stderr clear for the CLI.
const fs = require("node:fs");
const { join } = require("node:path");
const { isatty } = require("node:tty");
const { spawnSync } = require("node:child_process");

const STATES = Object.freeze({
  SessionStart: "idle",
  UserPromptSubmit: "working",
  PreToolUse: "working",
  PostToolUse: "working",
  PostToolUseFailure: "working",
  Notification: null,
  Stop: "done",
  StopFailure: "error",
  SessionEnd: "clear",
});

function eventState(event) {
  const name = event?.hook_event_name;
  if (event?.agent_id || typeof name !== "string" || !Object.hasOwn(STATES, name)) return;
  if (name === "Notification") {
    // PermissionRequest runs before the CLI decides whether it can show a
    // dialog. Only the prompt notification means it's waiting for a person.
    switch (event.notification_type) {
      case "permission_prompt":
      case "elicitation_dialog": return "blocked";
      case "idle_prompt": return "idle";
      default: return;
    }
  }
  if (name === "SessionStart" && event.source === "compact") return;
  if (name === "SessionEnd" && event.reason === "clear") return "idle";
  if (name === "PostToolUseFailure" && event.is_interrupt) return "idle";
  return STATES[name];
}

function writeTTY(path, data) {
  const { O_WRONLY, O_NOCTTY, O_NONBLOCK } = fs.constants;
  let fd;
  try {
    fd = fs.openSync(path, O_WRONLY | O_NOCTTY | O_NONBLOCK);
    return isatty(fd) && fs.writeSync(fd, data) === data.length;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function reportCore(state, write, run) {
  const fields = state === "clear" ? "state=clear" : `state=${state}:app=gigacode`;
  const data = `\x1b]7501;${fields}\x1b\\`;
  if (write("/dev/tty", data)) return;

  // A detached hook may only have pipes. Look for the CLI's controlling tty.
  let pid = process.ppid;
  for (let depth = 0; depth < 8 && pid > 1; depth++) {
    const { stdout } = run("/bin/ps", ["-p", String(pid), "-o", "ppid=,tty="],
      { encoding: "utf8", timeout: 300 });
    const row = stdout?.trim().match(/^(\d+)\s+(\S+)$/);
    if (!row) break;
    if (/^(ttys?\d+|pts\/\d+)$/.test(row[2])) {
      write(`/dev/${row[2]}`, data);
      break;
    }
    pid = Number(row[1]);
  }
}

function reportTui(state, env, run) {
  const action = state === "clear" ? "release-agent" : "report-agent";
  const args = ["pane", action, env.HERDR_PANE_ID, "--source", "gigacode", "--agent", "GigaCode"];
  // The TUI infers completion from working -> idle and has no error state.
  if (state !== "clear") args.push("--state", { done: "idle", error: "blocked" }[state] ?? state);
  run(env.HERDR_BIN_PATH || "herdr", args, { stdio: "ignore", timeout: 1000 });
}

function publish(database, terminal, event, state, report) {
  const { hook_event_name: name, session_id: session = null, timestamp: stamp = null } = event;
  const idleNotice = name === "Notification" && state === "idle";
  let db;
  let sent = false;
  try {
    // Keep the terminal write under the same lock as the ordering check.
    const { DatabaseSync } = require("node:sqlite");
    db = new DatabaseSync(database);
    db.exec(`PRAGMA busy_timeout = 1000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS latest (
        terminal TEXT PRIMARY KEY, session TEXT, stamp TEXT, state TEXT
      )`);
    const last = db.prepare("SELECT session, stamp, state FROM latest WHERE terminal=?").get(terminal);
    if (last) {
      if (stamp && last.stamp && stamp < last.stamp) return;
      if (name !== "SessionStart" && name !== "UserPromptSubmit") {
        if (session && last.session && session !== last.session) return;
        if (last.state === "clear" && name !== "SessionEnd") return;
      }
    }
    // An idle notice can signal interruption. Never let it dismiss Done or Error.
    if (idleNotice && last?.state !== "working" && last?.state !== "blocked") return;
    db.prepare("INSERT OR REPLACE INTO latest (terminal, session, stamp, state) VALUES (?, ?, ?, ?)")
      .run(terminal, session, stamp, state);
    sent = true;
    report(state);
    db.exec("COMMIT");
  } catch {
    // Without a usable database, only explicit events can be trusted.
    if (!sent && !idleNotice) report(state);
  } finally {
    db?.close();
  }
}

function main({
  env = process.env,
  read = () => JSON.parse(fs.readFileSync(0, "utf8")),
  database = join(__dirname, "herdr-gigacode.sqlite3"),
  write = writeTTY,
  run = spawnSync,
} = {}) {
  let terminal, report;
  if (env.HC_TERMINAL_ID) {
    const server = env.HC_TERMINAL_SOCKET || env.HC_SESSION || "";
    terminal = `hc:${server}:${env.HC_TERMINAL_ID}`;
    report = state => reportCore(state, write, run);
  } else if (env.HERDR_PANE_ID && env.HERDR_SOCKET_PATH) {
    terminal = `tui:${env.HERDR_SOCKET_PATH}:${env.HERDR_PANE_ID}`;
    report = state => reportTui(state, env, run);
  } else {
    return;
  }

  const event = read();
  const state = eventState(event);
  if (state) publish(database, terminal, event, state, report);
}

module.exports = { STATES, main };

if (require.main === module) {
  try {
    main();
  } catch {
    // Hook failures must never interrupt the CLI.
  }
}
