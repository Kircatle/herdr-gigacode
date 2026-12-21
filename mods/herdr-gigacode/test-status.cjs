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
