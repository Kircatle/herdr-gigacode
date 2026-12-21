"use strict";

const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const { isBuiltin } = require("node:module");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const { main } = require("./herdr-gigacode.cjs");

const needsSQLite = { skip: !isBuiltin("node:sqlite") && "node:sqlite is unavailable" };

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), "gigacode-hook-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const writes = [], calls = [];
  const hook = join(dir, "herdr-gigacode.cjs");
  fs.copyFileSync(join(__dirname, "herdr-gigacode.cjs"), hook);
  const options = {
    env: { HC_TERMINAL_ID: "1" },
    database: join(dir, "herdr-gigacode.sqlite3"),
    defer: confirm => confirm(),
    write(path, data) { writes.push([path, data]); return true; },
    run(command, args) { calls.push([command, ...args]); return {}; },
  };
  function emit(name, fields = {}) {
    main({ ...options, read: () => ({ hook_event_name: name, session_id: "a", ...fields }) });
  }
  function idle(fields = {}) {
    emit("Notification", { notification_type: "idle_prompt", ...fields });
  }
  function checkCore(...states) {
    assert.deepEqual(calls, []);
    assert.deepEqual(writes, states.map(state => [
      "/dev/tty", `\x1b]7501;state=${state}${state === "clear" ? "" : ":app=gigacode"}\x1b\\`,
    ]));
  }
  return { dir, hook, options, emit, idle, checkCore, writes, calls };
}

test("Desktop status follows the main session and preserves Done on idle notifications", t => {
  const { emit, idle, checkCore } = fixture(t);
  emit("SessionStart");
  emit("UserPromptSubmit");
  emit("SessionStart", { source: "compact" });
  emit("Stop", { agent_id: "child" });
  emit("Notification", { notification_type: "permission_prompt" });
  emit("PostToolUse");
  emit("Stop");
  idle();
  emit("SessionEnd");
  idle();
  checkCore("idle", "working", "blocked", "working", "done", "clear");
});

test("a permission check without a dialog never asks for attention", t => {
  const { emit, checkCore } = fixture(t);
  emit("UserPromptSubmit");
  // Old sessions can still invoke the hook before the CLI decides whether to ask.
  emit("PermissionRequest");
  emit("Stop");
  checkCore("working", "done");
});

test("a question batch releases Needs you after the last answer, even without individual results", needsSQLite, t => {
  const { emit, checkCore } = fixture(t);
  const ask = { notification_type: "permission_prompt" };
  const answered = { tool_name: "ask_user_question", tool_call_id: "q1", status: "success" };
  const cancelled = { ...answered, tool_call_id: "q2", status: "cancelled" };
  emit("UserPromptSubmit");
  emit("Notification", ask);
  emit("Notification", ask);
  emit("PostToolBatch", { tool_calls: [] });
  emit("PostToolBatch", { tool_calls: [answered, { status: "awaiting_approval" }] });
  checkCore("working", "blocked", "blocked");
  emit("PostToolBatch", { tool_calls: [answered, cancelled] });
  emit("Notification", { notification_type: "elicitation_dialog" });
  emit("PostToolBatch", { agent_id: "child", tool_calls: [answered] });
  emit("PostToolBatch", { session_id: "other", tool_calls: [answered] });
  checkCore("working", "blocked", "blocked", "working", "blocked");
  emit("PostToolBatch", { tool_calls: [cancelled] });
  emit("Notification", ask);
  emit("PostToolBatch", { tool_calls: [answered] });
  checkCore("working", "blocked", "blocked", "working", "blocked", "idle");
});

test("late dialogs cannot reopen a completed turn or overtake an answer at the same timestamp", needsSQLite, t => {
  const { emit, idle, checkCore } = fixture(t);
  const timestamp = "2026-01-01T00:00:01.000Z";
  const dialog = { notification_type: "permission_prompt", timestamp };
  emit("UserPromptSubmit");
  emit("Notification", dialog);
  emit("PreToolUse", { timestamp });
  emit("PostToolUse", { timestamp });
  emit("Notification", dialog);
  checkCore("working", "blocked", "working", "working");
  emit("Stop", { timestamp });
  emit("Notification", { notification_type: "elicitation_dialog" });
  emit("PostToolBatch", { tool_calls: [{ status: "cancelled" }] });
  idle();
  emit("Notification", { ...dialog, timestamp: "2026-01-01T00:00:02.000Z" });
  emit("UserPromptSubmit");
  emit("Notification", dialog);
  emit("StopFailure");
  emit("Notification", dialog);
  checkCore("working", "blocked", "working", "working", "done", "working", "blocked", "error");
});

test("a cancelled question leaves an unrelated running shell working", needsSQLite, t => {
  const { emit, idle, checkCore } = fixture(t);
  emit("UserPromptSubmit");
  emit("PreToolUse", { tool_use_id: "toolu_shell", tool_call_id: "shell" });
  emit("Notification", { notification_type: "permission_prompt" });
  emit("PostToolBatch", { tool_calls: [{ tool_call_id: "q", status: "cancelled" }] });
  idle();
  checkCore("working", "working", "blocked", "working");
  emit("PostToolUse", { tool_use_id: "toolu_shell", tool_call_id: "shell" });
  idle();
  checkCore("working", "working", "blocked", "working", "working", "idle");
});

test("without a batch event, returning to the prompt releases only the dialog", needsSQLite, t => {
  const { emit, idle, checkCore } = fixture(t);
  const shell = { tool_use_id: "shell" };
  emit("UserPromptSubmit");
  emit("PreToolUse", shell);
  emit("Notification", { notification_type: "elicitation_dialog" });
  idle();
  idle();
  checkCore("working", "working", "blocked", "working");
  emit("PostToolUse", shell);
  emit("Stop");
  checkCore("working", "working", "blocked", "working", "working", "done");
});

test("a finished batch releases tool IDs when the CLI missed the individual result", needsSQLite, t => {
  const { emit, idle, checkCore } = fixture(t);
  emit("UserPromptSubmit");
  emit("PreToolUse", { tool_use_id: "toolu_q", tool_call_id: "q" });
  emit("Notification", { notification_type: "permission_prompt" });
  emit("PostToolBatch", { tool_calls: [{ tool_use_id: "q", tool_call_id: "q", status: "success" }] });
  idle();
  checkCore("working", "working", "blocked", "working", "idle");
});

test("a visible prompt blocks until execution starts, even for a long tool call", needsSQLite, t => {
  const { emit, checkCore } = fixture(t);
  emit("UserPromptSubmit");
  emit("PermissionRequest");
  const prompt = { notification_type: "permission_prompt", timestamp: "2026-01-01T00:00:01.000Z" };
  emit("Notification", prompt);
  checkCore("working", "blocked");
  emit("PreToolUse", { agent_id: "child" });
  checkCore("working", "blocked");
  emit("PreToolUse", { timestamp: "2026-01-01T00:00:02.000Z" });
  emit("Notification", prompt);
  checkCore("working", "blocked", "working");
  emit("PostToolUse");
  emit("Stop");
  checkCore("working", "blocked", "working", "working", "done");
});

test("brief idle notices between tool calls never interrupt Working", needsSQLite, t => {
  const { emit, idle, checkCore, options } = fixture(t);
  const pending = [];
  options.defer = confirm => pending.push(confirm);
  emit("UserPromptSubmit");
  // Later hooks can repeat the same state, even with missing or equal timestamps.
  for (const name of ["PreToolUse", "PostToolUse", "UserPromptSubmit"]) {
    const fields = name === "PreToolUse" ? {} : { timestamp: "2026-01-01T00:00:01.000Z" };
    idle(fields);
    emit(name, fields);
  }
  assert.equal(pending.length, 3);
  for (const confirm of pending) confirm();
  checkCore("working", "working", "working", "working");
  idle();
  emit("Stop");
  pending.pop()();
  checkCore("working", "working", "working", "working", "done");
});

test("a shell retry after a settled idle notice stays working throughout sleep", needsSQLite, t => {
  const { emit, idle, checkCore } = fixture(t);
  const at = seconds => ({ timestamp: new Date(seconds * 1000).toISOString() });
  const shell = { tool_name: "Shell", tool_use_id: "sleep", tool_input: { command: "sleep 30" } };
  emit("UserPromptSubmit", at(0));
  // The first attempt can fail validation before any tool hook runs.
  idle(at(1));
  emit("PreToolUse", { ...shell, ...at(0) });
  emit("PreToolUse", { ...shell, session_id: "other", ...at(2) });
  emit("PostToolUse", { ...shell, ...at(2) });
  checkCore("working", "idle");
  emit("PreToolUse", { ...shell, ...at(3) });
  idle(at(12));
  checkCore("working", "idle", "working");
  emit("PostToolUse", { ...shell, ...at(33) });
  emit("Stop", at(34));
  idle(at(35));
  checkCore("working", "idle", "working", "working", "done");
});

test("idle waits for all running tools, including overlapping calls and failures", needsSQLite, t => {
  const { emit, idle, checkCore } = fixture(t);
  const first = { tool_use_id: "first" }, second = { tool_call_id: "second" };
  emit("UserPromptSubmit");
  emit("PreToolUse", first);
  idle();
  emit("PreToolUse", second);
  emit("PostToolUseFailure", first);
  idle();
  checkCore("working", "working", "working", "working");
  emit("PostToolUse", second);
  idle();
  checkCore("working", "working", "working", "working", "working", "idle");
});

test("tool starts cannot undo an explicit stop, interruption or reset", needsSQLite, t => {
  const { emit, idle, checkCore } = fixture(t);
  const tool = { tool_use_id: "running" };
  for (const end of ["Stop", "StopFailure", "PostToolUseFailure", "SessionEnd"]) {
    emit("UserPromptSubmit");
    emit("PreToolUse", tool);
    emit(end, { ...tool, is_interrupt: true, reason: "clear" });
    idle();
    emit("PreToolUse", { tool_use_id: "late" });
  }
  emit("UserPromptSubmit");
  idle();
  checkCore("working", "working", "done", "working", "working", "error",
    "working", "working", "idle", "working", "working", "idle", "working", "idle");
});

test("only an unconfirmed idle notice waits, independently per terminal", needsSQLite, t => {
  const { emit, idle, checkCore, options } = fixture(t);
  let confirm;
  options.defer = callback => { confirm = callback; };
  emit("UserPromptSubmit");
  idle();
  checkCore("working");
  options.env = { HC_TERMINAL_ID: "2" };
  emit("UserPromptSubmit", { session_id: "b" });
  confirm();
  checkCore("working", "working", "idle");
  idle({ session_id: "b" });
  emit("Notification", { session_id: "b", notification_type: "permission_prompt" });
  confirm();
  idle({ session_id: "b" });
  emit("PreToolUse", { session_id: "b" });
  confirm();
  idle({ session_id: "b" });
  emit("PostToolUseFailure", { session_id: "b", is_interrupt: true });
  confirm();
  checkCore("working", "working", "idle", "blocked", "working", "idle");
});

test("pending idle reports cannot cross a reset or session exit", needsSQLite, t => {
  const { emit, idle, checkCore, options } = fixture(t);
  let confirm;
  options.defer = callback => { confirm = callback; };
  emit("UserPromptSubmit");
  idle();
  emit("SessionEnd");
  emit("SessionStart", { session_id: "b" });
  emit("UserPromptSubmit", { session_id: "b" });
  confirm();
  idle({ session_id: "b" });
  emit("SessionEnd", { session_id: "b", reason: "clear" });
  confirm();
  checkCore("working", "clear", "idle", "working", "idle");
});

test("late tool hooks cannot restart a finished, failed or cancelled turn", needsSQLite, t => {
  const { emit, idle, checkCore } = fixture(t);
  for (const end of ["Stop", "StopFailure", "idle"]) {
    emit("UserPromptSubmit");
    if (end === "idle") idle();
    else emit(end);
    for (const name of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) {
      emit(name, { timestamp: "2026-01-01T00:00:05.000Z" });
    }
    emit("PostToolUseFailure", { is_interrupt: true });
  }
  emit("UserPromptSubmit");
  checkCore("working", "done", "working", "error", "working", "idle", "working");
});

test("internal prompts such as suggested follow-ups do not start a user turn", t => {
  const { emit, checkCore } = fixture(t);
  emit("Stop");
  for (const prompt_id of ["prompt_suggestion", "speculation", "forked_query", "side-query:helper"]) {
    emit("UserPromptSubmit", { prompt_id });
    emit("PreToolUse", { prompt_id });
  }
  emit("UserPromptSubmit", { prompt_id: "next" });
  checkCore("done", "working");
});

test("a failed terminal write lets the next idle notice clear the spinner", needsSQLite, t => {
  const { emit, idle, checkCore, options } = fixture(t);
  emit("UserPromptSubmit");
  emit("PreToolUse", { tool_use_id: "unfinished" });
  const { write, run } = options;
  options.write = () => false;
  options.run = () => ({ stdout: "2 ttys001" });
  emit("Stop");
  Object.assign(options, { write, run });
  idle();
  checkCore("working", "working", "idle");
});

test("idle repairs a lost final report only for the same still-busy core terminal", needsSQLite, t => {
  const { emit, idle, checkCore, options } = fixture(t);
  options.env.HC_TERMINAL_SOCKET = "/core/socket";
  let current = { app: "gigacode", state: "working" };
  let time = 1000;
  const queries = [];
  options.run = (cmd, args, opts) => {
    queries.push([cmd, ...args, opts.env.HC_SOCKET]);
    return { status: 0, stdout: JSON.stringify({ address: "1", state: "live", status: current, status_ms: time }) };
  };
  const returned = () => idle({ timestamp: new Date(2000).toISOString() });
  emit("UserPromptSubmit");
  emit("Stop");
  returned();
  checkCore("working", "done", "done");
  assert.deepEqual(queries, [["hc", "get", "--json", "--", "1", "/core/socket"]]);
  current.state = "done";
  returned();
  current.app = "other";
  current.state = "working";
  returned();
  current.app = "gigacode";
  time = 3000;
  returned();
  checkCore("working", "done", "done");
  emit("UserPromptSubmit", { timestamp: new Date(3000).toISOString() });
  returned();
  emit("StopFailure", { timestamp: new Date(4000).toISOString() });
  idle({ timestamp: new Date(5000).toISOString() });
  checkCore("working", "done", "done", "working", "error", "error");
});

test("without SQLite only an older, active GigaCode status can be cleared on idle", t => {
  const { dir, options, idle, emit, checkCore } = fixture(t);
  options.database = dir;
  options.env.HC_TERMINAL_SOCKET = "/core/socket";
  const row = { address: "1", state: "live", status: { app: "gigacode", state: "working" }, status_ms: 1000 };
  options.run = () => ({ status: 0, stdout: JSON.stringify(row) });
  const fields = { timestamp: new Date(2000).toISOString() };
  idle(fields);
  row.status.state = "done";
  idle(fields);
  emit("PostToolUse", fields);
  row.status.state = "working";
  row.status_ms = 3000;
  idle(fields);
  row.status_ms = 1000;
  row.address = "2";
  idle(fields);
  options.run = () => ({ status: 1, stdout: "" });
  idle(fields);
  checkCore("idle");
});

test("without SQLite a batch can release a live question but not overwrite a completed turn", t => {
  const { dir, options, emit, checkCore } = fixture(t);
  options.database = dir;
  options.env.HC_TERMINAL_SOCKET = "/core/socket";
  const row = { address: "1", state: "live", status: { app: "gigacode", state: "blocked" }, status_ms: 1000 };
  const timestamp = new Date(2000).toISOString();
  const batch = () => emit("PostToolBatch", { timestamp, tool_calls: [{ status: "cancelled" }] });
  options.run = () => ({ status: 0, stdout: JSON.stringify(row) });
  batch();
  row.status.state = "done";
  emit("Notification", { timestamp, notification_type: "permission_prompt" });
  batch();
  options.run = () => ({ status: 1 });
  batch();
  checkCore("idle");
});

test("interruptions return to idle while old notifications and errors keep their status", needsSQLite, t => {
  const { emit, idle, checkCore } = fixture(t);
  idle();
  emit("UserPromptSubmit", { timestamp: "2026-01-01T00:00:03.000Z" });
  idle({ timestamp: "2026-01-01T00:00:02.000Z" });
  checkCore("working");
  emit("Notification", { notification_type: "permission_prompt" });
  idle();
  emit("UserPromptSubmit");
  emit("PostToolUseFailure", { is_interrupt: true });
  emit("StopFailure");
  idle();
  checkCore("working", "blocked", "idle", "working", "idle", "error");
});

test("terminals have independent sessions and discard events after clear or exit", needsSQLite, t => {
  const { emit, idle, checkCore, options } = fixture(t);
  emit("UserPromptSubmit");
  options.env.HC_TERMINAL_ID = "2";
  emit("SessionStart", { session_id: "b" });
  emit("SessionEnd", { session_id: "b", reason: "clear" });
  emit("SessionStart", { session_id: "c" });
  emit("SessionEnd", { session_id: "b" });
  options.env.HC_TERMINAL_ID = "1";
  idle();
  emit("SessionEnd");
  emit("PostToolUse");
  checkCore("working", "idle", "idle", "idle", "idle", "clear");
});

test("TUI reports pane transitions and releases the agent on exit", t => {
  const { options, emit, calls, writes } = fixture(t);
  options.env = { HERDR_SOCKET_PATH: "/s", HERDR_PANE_ID: "7", HERDR_BIN_PATH: "/bin/herdr" };
  for (const event of ["UserPromptSubmit", "Stop", "StopFailure", "SessionEnd"]) emit(event);
  const pane = ["7", "--source", "gigacode", "--agent", "GigaCode"];
  assert.deepEqual(calls, [
    ...["working", "idle", "blocked"].map(s => ["/bin/herdr", "pane", "report-agent", ...pane, "--state", s]),
    ["/bin/herdr", "pane", "release-agent", ...pane],
  ]);
  assert.deepEqual(writes, []);
});

test("detached hook walks the parent chain and only writes to a recognized terminal", t => {
  const { emit, options, writes } = fixture(t);
  const rows = ["  900   ??", "  100    ../../file", "    2  pts/41"];
  options.run = () => ({ stdout: rows.shift() });
  options.write = path => { writes.push(path); return false; };
  emit("Notification", { notification_type: "elicitation_dialog" });
  assert.deepEqual(writes, ["/dev/tty", "/dev/pts/41"]);
});

test("unavailable database skips ambiguous idle notices but reports explicit events", t => {
  const { options, dir, emit, idle, checkCore } = fixture(t);
  options.database = dir;
  emit("SessionStart");
  emit("PostToolUseFailure");
  idle();
  emit("Stop");
  idle();
  checkCore("idle", "working", "done");
});

test("outside Herdr, malformed input and unknown events stay silent and create no state", t => {
  const { hook, options, dir } = fixture(t);
  for (const [env, input] of [
    [{}, '{"hook_event_name":"UserPromptSubmit"}'],
    [options.env, '{"hook_event_name":"constructor"}'],
    [options.env, "incomplete"],
    [options.env, "null"],
  ]) {
    const result = spawnSync(process.execPath, [hook], { cwd: dir, env, input, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout + result.stderr, "");
  }
  assert.equal(fs.existsSync(options.database), false);
});

test("concurrent hook processes preserve the latest event and store no prompt text", needsSQLite, async t => {
  const { dir, hook, options } = fixture(t);
  const { DatabaseSync } = require("node:sqlite");
  const server = join(dir, "socket");
  const env = { HERDR_PANE_ID: "1", HERDR_SOCKET_PATH: server, HERDR_BIN_PATH: "/usr/bin/true" };
  const messages = ["UserPromptSubmit", "Notification", "PreToolUse", "PostToolUse", "Stop"];
  await Promise.all(messages.map(async (name, index) => {
    const child = spawn(process.execPath, ["--no-warnings", hook], { cwd: dir, env });
    const output = [];
    child.stdout.on("data", b => output.push(b));
    child.stderr.on("data", b => output.push(b));
    child.stdin.end(JSON.stringify({
      hook_event_name: name, session_id: "s", timestamp: new Date(index * 1000).toISOString(),
      notification_type: name === "Notification" ? "permission_prompt" : undefined,
      prompt: "private prompt", tool_response: "private result",
    }));
    const [code] = await once(child, "close");
    assert.deepEqual(output, []);
    assert.equal(code, 0);
  }));
  const db = new DatabaseSync(options.database);
  try {
    const rows = db.prepare("SELECT * FROM latest").all();
    assert.equal(rows.length, 1);
    assert.deepEqual({ ...rows[0] }, {
      terminal: `tui:${server}:1`, session: "s", stamp: "1970-01-01T00:00:04.000Z", state: "done",
    });
  } finally {
    db.close();
  }
  assert.equal(fs.readFileSync(options.database).includes("private "), false);
});
