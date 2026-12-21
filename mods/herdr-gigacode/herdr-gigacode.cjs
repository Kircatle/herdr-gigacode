"use strict";

// GigaCode command hook. Keep stdout and stderr clear for the CLI.
const fs = require("node:fs");
const { join } = require("node:path");
const { isatty } = require("node:tty");
const { spawnSync } = require("node:child_process");

// The CLI can briefly show its prompt while handing tool results back to the model.
const IDLE_GRACE_MS = 600;

const STATES = Object.freeze({
  SessionStart: "idle",
  UserPromptSubmit: "working",
  PreToolUse: "working",
  PostToolUse: "working",
  PostToolUseFailure: "working",
  PostToolBatch: "working",
  Notification: null,
  Stop: "done",
  StopFailure: "error",
  SessionEnd: "clear",
});

function eventState(event) {
  const name = event?.hook_event_name;
  if (event?.agent_id || typeof name !== "string" || !Object.hasOwn(STATES, name)) return;
  // GigaCode can run internal queries after returning to the input box.
  const prompt = event.prompt_id;
  if (prompt === "prompt_suggestion" || prompt === "speculation" || prompt === "forked_query" ||
      (typeof prompt === "string" && prompt.startsWith("side-query:"))) return;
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
  if (name === "PostToolBatch") {
    // Cancelling a question before execution skips the individual tool hooks.
    // GigaCode continues with the results unless the whole batch was cancelled.
    const calls = event.tool_calls;
    if (!Array.isArray(calls) || !calls.length ||
        !calls.every(call => ["success", "error", "cancelled"].includes(call?.status))) return;
    if (calls.every(call => call.status === "cancelled")) return "idle";
  }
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
  if (write("/dev/tty", data)) return true;

  // A detached hook may only have pipes. Look for the CLI's controlling tty.
  let pid = process.ppid;
  for (let depth = 0; depth < 8 && pid > 1; depth++) {
    const { stdout } = run("/bin/ps", ["-p", String(pid), "-o", "ppid=,tty="],
      { encoding: "utf8", timeout: 300 });
    const row = stdout?.trim().match(/^(\d+)\s+(\S+)$/);
    if (!row) break;
    if (/^(ttys?\d+|pts\/\d+)$/.test(row[2])) {
      return write(`/dev/${row[2]}`, data);
    }
    pid = Number(row[1]);
  }
  return false;
}

// A successful tty write doesn't guarantee that core received the OSC record.
// Check only the originating terminal and never replace a newer turn.
function coreState(env, run, stamp) {
  const time = Date.parse(stamp);
  if (!env.HC_TERMINAL_ID || !env.HC_TERMINAL_SOCKET || !Number.isFinite(time)) return;
  try {
    const { status, stdout } = run("hc", ["get", "--json", "--", env.HC_TERMINAL_ID], {
      env: { ...env, HC_SOCKET: env.HC_TERMINAL_SOCKET }, encoding: "utf8", timeout: 300,
    });
    if (status !== 0) return;
    const row = JSON.parse(stdout);
    if (row.address !== env.HC_TERMINAL_ID || row.state !== "live" || row.status?.app !== "gigacode" ||
        !Number.isFinite(row.status_ms) || row.status_ms > time) return null;
    return row.status.state;
  } catch {
    // A missing hc or an unreachable core cannot confirm a pending report.
  }
}

function reportTui(state, env, run) {
  const action = state === "clear" ? "release-agent" : "report-agent";
  const args = ["pane", action, env.HERDR_PANE_ID, "--source", "gigacode", "--agent", "GigaCode"];
  // The TUI infers completion from working -> idle and has no error state.
  if (state !== "clear") args.push("--state", { done: "idle", error: "blocked" }[state] ?? state);
  run(env.HERDR_BIN_PATH || "herdr", args, { stdio: "ignore", timeout: 1000 });
}

const active = state => state === "working" || state === "blocked";

// PostToolBatch uses the original call ID, not the per-invocation toolu_ ID.
function callId(tool) {
  return [tool.tool_call_id, tool.tool_use_id].find(id => typeof id === "string" && id) ?? "";
}

function publish({ database, terminal, event, state, report, current }, pending) {
  const { hook_event_name: name, session_id: session = null, timestamp: stamp = null } = event;
  const idleNotice = name === "Notification" && state === "idle";
  const tool = name === "PreToolUse" || name === "PostToolUse" || name === "PostToolUseFailure";
  const batch = name === "PostToolBatch";
  const toolId = callId(event);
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
      );
      CREATE TABLE IF NOT EXISTS running_tools (
        terminal TEXT, id TEXT, PRIMARY KEY (terminal, id)
      ) WITHOUT ROWID`);
    const last = db.prepare("SELECT rowid, session, stamp, state FROM latest WHERE terminal=?").get(terminal);
    // INSERT OR REPLACE gives each accepted event a new rowid, even when
    // the state stays working and the timestamps are absent or identical.
    if (pending && pending.rowid !== last?.rowid) return;
    if (last) {
      if (stamp && last.stamp && stamp < last.stamp) return;
      if (name !== "SessionStart" && name !== "UserPromptSubmit") {
        if (session && last.session && session !== last.session) return;
        if (last.state === "clear" && name !== "SessionEnd") return;
        // Dialog notifications run asynchronously. A finished turn stays
        // settled, and an answer wins a timestamp tie with its question.
        if (state === "blocked" && !active(last.state) && last.state !== "idle_prompt") return;
        if (state === "blocked" && stamp && stamp === last.stamp && last.state === "working") return;
        // A retry can start after the prompt has already appeared between
        // calls. Only a new invocation can resume it, never a late result.
        const retry = last.state === "idle_prompt" && name === "PreToolUse" && toolId !== "";
        if (tool && !active(last.state) && !retry) return;
      }
    }
    const running = () => db.prepare("SELECT 1 FROM running_tools WHERE terminal=?").get(terminal);
    if (batch) {
      if (!active(last?.state)) return;
      const finish = db.prepare("DELETE FROM running_tools WHERE terminal=? AND id=?");
      for (const call of event.tool_calls) {
        const id = callId(call);
        if (id) finish.run(terminal, id);
      }
      if (state === "idle" && running()) state = "working";
    }
    if (idleNotice && !pending && (!last || active(last.state))) return { rowid: last?.rowid };
    if (idleNotice && running()) {
      if (last?.state !== "blocked") return;
      // The dialog closed, but a different tool may still be executing.
      state = "working";
    }
    if (idleNotice && !active(last?.state)) {
      // Preserve the result on idle, retrying it only if core still shows work.
      if (!active(current(stamp))) return;
      if (last?.state === "done" || last?.state === "error") state = last.state;
    }
    // A quiet shell command is still running. Track only invocation IDs so
    // one tool finishing cannot clear another one's protection against idle.
    if (name === "UserPromptSubmit" || !active(state)) {
      db.prepare("DELETE FROM running_tools WHERE terminal=?").run(terminal);
    } else if (name === "PreToolUse") {
      db.prepare("INSERT OR IGNORE INTO running_tools VALUES (?, ?)").run(terminal, toolId);
    } else if (tool) {
      db.prepare("DELETE FROM running_tools WHERE terminal=? AND id=?").run(terminal, toolId);
    }
    sent = true;
    // Release finished tools even if the tty write failed. Leave the last
    // delivered status intact so idle_prompt can still repair a missed Stop.
    if (report(state) !== false) {
      const fallback = idleNotice && state === "idle" && (active(last?.state) || last?.state === "idle_prompt");
      db.prepare("INSERT OR REPLACE INTO latest (terminal, session, stamp, state) VALUES (?, ?, ?, ?)")
        .run(terminal, session, stamp, fallback ? "idle_prompt" : state);
    }
    db.exec("COMMIT");
  } catch {
    if (sent) return;
    // Without SQLite, use the live status when available.
    if (idleNotice && !pending) return {};
    if (idleNotice && !active(current(stamp))) return;
    if (tool || batch || state === "blocked") {
      const live = current(stamp);
      if ((batch || live !== undefined) && !active(live)) return;
    }
    report(state);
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
  defer = setTimeout,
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
  if (!state) return;
  const update = { database, terminal, event, state, report, current: stamp => coreState(env, run, stamp) };
  const pending = publish(update);
  // Notification hooks run asynchronously. Release SQLite before waiting so
  // new work, permission dialogs and explicit stops can take effect immediately.
  if (pending) defer(() => publish(update, pending), IDLE_GRACE_MS);
}

module.exports = { STATES, main };

if (require.main === module) {
  try {
    main();
  } catch {
    // Hook failures must never interrupt the CLI.
  }
}
