"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, isAbsolute, join } = require("node:path");
const test = require("node:test");
const { STATES } = require("./herdr-gigacode.cjs");

const NAME = "herdr-gigacode";
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const program = file => read(file).programs.gigacode;

function executable(file, body) {
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, "#!/bin/sh\n" + body + "\n", { mode: 0o755 });
}

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), "herdr-gigacode-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = join(root, "developer's home");
  const profile = join(home, "desktop");
  const programs = join(profile, "programs.json");
  const settings = join(home, "cli", "settings.json");
  const bin = join(home, ".local", "bin");
  const runtime = join(root, "runtime");
  for (const dir of [profile, dirname(settings), bin, runtime]) fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(process.execPath, join(runtime, "node"));
  const env = {
    HOME: home, PATH: [bin, runtime, "/bin", "/usr/bin"].join(":"),
    HERDR_APP_HOME: profile, GIGACODE_HOME: dirname(settings),
  };
  const options = { cwd: home, env, encoding: "utf8", timeout: 10000 };
  function invoke(...args) {
    return spawnSync(process.execPath, [join(__dirname, "install.js"), ...args], options);
  }
  function install(...args) {
    const result = invoke(...args);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result;
  }
  function run(event, extra = {}) {
    const command = read(settings).hooks[event][0].hooks[0].command;
    return execFileSync("/bin/sh", ["-c", command], {
      ...options, env: { ...env, ...extra }, input: JSON.stringify({ hook_event_name: event }),
    });
  }
  return { home, profile, settings, programs, env, bin, runtime, options, invoke, install, run };
}

test("the mod folder installs on its own and works after removing the source", t => {
  const { home, bin, env, options } = fixture(t);
  const source = join(home, "standalone mod");
  const defaults = program(join(__dirname, "programs.json"));
  assert.ok(!isAbsolute(defaults.icon) && !defaults.icon.split("/").includes(".."));
  executable(join(bin, "gigacode"), "echo standalone");
  fs.cpSync(__dirname, source, { recursive: true });
  delete env.HERDR_APP_HOME;
  delete env.GIGACODE_HOME;
  execFileSync("/bin/sh", ["run-node", "install.js"], { ...options, cwd: source });
  fs.rmSync(source, { recursive: true });

  const profile = join(home, ".config", "herdr-app");
  const installed = program(join(profile, "programs.json"));
  assert.deepEqual(installed, { ...defaults, run: [NAME], match: [NAME] });
  assert.equal(execFileSync(installed.run[0], [], options), "standalone\n");
  assert.deepEqual(fs.readFileSync(join(profile, installed.icon)), fs.readFileSync(join(__dirname, defaults.icon)));
  const mod = join(profile, "mods", NAME);
  const manifest = read(join(mod, "mod.json"));
  assert.equal(manifest.place, "none");
  assert.equal(manifest.palette[0].args.name, NAME);
  assert.deepEqual(fs.readFileSync(join(mod, "main.js")), fs.readFileSync(join(__dirname, "main.js")));

  const command = read(join(home, ".gigacode", "settings.json")).hooks.SessionStart[0].hooks[0].command;
  const herdr = join(bin, "herdr");
  executable(herdr, 'printf "%s" "$*" > "$HOME/report"');
  const result = execFileSync("/bin/sh", ["-c", command], {
    ...options, input: '{"hook_event_name":"SessionStart"}',
    env: { ...env, HERDR_PANE_ID: "7", HERDR_SOCKET_PATH: "/s", HERDR_BIN_PATH: herdr },
  });
  assert.equal(result, "");
  assert.equal(fs.readFileSync(join(home, "report"), "utf8"), "pane report-agent 7 --source gigacode --agent GigaCode --state idle");
});

test("a mod copied into Herdr can finish setup in place without nesting another mod", t => {
  const { profile, programs, settings, options, bin } = fixture(t);
  const mod = join(profile, "mods", NAME);
  fs.cpSync(__dirname, mod, { recursive: true });
  executable(join(bin, "gigacode"), "exit 0");
  const install = () => execFileSync("/bin/sh", ["run-node", "install.js"], { ...options, cwd: mod });
  install();
  assert.ok(!fs.existsSync(join(mod, "mods")));
  assert.ok(fs.existsSync(join(profile, program(programs).icon)));
  assert.ok(read(settings).hooks.SessionStart[0].hooks[0].command.includes("herdr-gigacode.cjs"));
  assert.match(install(), /up to date/);
});

test("the installer and hook follow GigaCode's bundled Node across updates without a system Node", t => {
  const { home, bin, env, options, run } = fixture(t);
  const root = join(home, ".local", "opt", "gigacode-cli");
  const version = join(root, "current-version.txt");
  const runtime = label => join(root, label, "runtime", "node", "bin", "node");
  const herdr = join(bin, "herdr");
  executable(herdr, 'printf "%s" "$*" > "$HOME/report"');
  executable(join(bin, "gigacode"), "exit 0");
  fs.symlinkSync("/bin/sh", join(bin, "sh"));
  env.PATH = bin;
  for (const label of ["1.2.3", "2.0.0"]) {
    fs.mkdirSync(dirname(runtime(label)), { recursive: true });
    fs.symlinkSync(process.execPath, runtime(label));
  }
  fs.writeFileSync(version, "1.2.3\n");
  execFileSync("/bin/sh", [join(__dirname, "run-node"), join(__dirname, "install.js")], options);
  fs.writeFileSync(version, "2.0.0\n");
  fs.unlinkSync(runtime("1.2.3"));
  const tui = { HERDR_PANE_ID: "8", HERDR_SOCKET_PATH: "/s", HERDR_BIN_PATH: herdr };
  assert.equal(run("Stop", tui), "");
  assert.match(fs.readFileSync(join(home, "report"), "utf8"), /pane report-agent 8 .*--state idle/);

  // A packaged CLI can also identify its runtime directly, without the version file.
  fs.unlinkSync(version);
  const launcher = join(root, "2.0.0", "bin", "gigacode");
  executable(launcher, "exit 0");
  assert.equal(run("UserPromptSubmit", { ...tui, GIGACODE_PACKAGED_LAUNCH: "1", QWEN_CODE_CLI: launcher }), "");
  assert.match(fs.readFileSync(join(home, "report"), "utf8"), /--state working$/);
});

test("upgrade the previous palette hint while preserving local edits", t => {
  const { profile, install } = fixture(t);
  const view = join(profile, "mods", NAME, "main.js");
  install("--desktop-only");
  const current = fs.readFileSync(view, "utf8");
  const previous = current.replace("the herdr-gigacode installer", "install.py from herdr-gigacode");
  assert.notEqual(previous, current);
  fs.writeFileSync(view, previous);
  install("--desktop-only");
  assert.equal(fs.readFileSync(view, "utf8"), current);
  const edited = previous + "// Personal edits\n";
  fs.writeFileSync(view, edited);
  install("--desktop-only");
  assert.equal(fs.readFileSync(view, "utf8"), edited);
});

test("an existing palette mod is kept intact", t => {
  const { profile, programs, install } = fixture(t);
  const mod = join(profile, "mods", NAME);
  fs.mkdirSync(mod, { recursive: true });
  fs.writeFileSync(join(mod, "main.js"), "// Personal mod");
  assert.ok(install("--desktop-only").stderr.includes(mod));
  assert.equal(fs.readFileSync(join(mod, "main.js"), "utf8"), "// Personal mod");
  assert.ok(!fs.existsSync(join(mod, "mod.json")));
  assert.ok(fs.existsSync(programs));
});

test("upgrades restore the color icon and preserve a custom icon or launch command", t => {
  const { profile, programs, install } = fixture(t);
  const original = { icon: "assets/herdr-gigacode/gigacode.svg", tint: true, tile: "#087B63", run: ["custom"] };
  write(programs, { programs: { gigacode: original } });
  install("--desktop-only");
  const entry = program(programs);
  assert.equal(entry.tint, false);
  assert.equal(entry.tile, "#FFFFFF");
  assert.deepEqual(entry.run, ["custom"]);
  assert.match(fs.readFileSync(join(profile, entry.icon), "utf8"), /linearGradient/);
  assert.match(install("--desktop-only").stdout, /up to date/);

  original.icon = "my-icons/custom.svg";
  write(programs, { programs: { gigacode: original } });
  install("--desktop-only");
  const custom = program(programs);
  for (const [key, value] of Object.entries(original)) assert.deepEqual(custom[key], value);
});

test("launcher follows changes to PATH after installation", t => {
  const { home, programs, env, install, options } = fixture(t);
  const paths = ["first", "second"].map(label => {
    const folder = join(home, label);
    executable(join(folder, "gigacode"), 'test "$#" -eq 0 || exit 1\necho ' + label);
    return folder;
  });
  const path = env.PATH;
  env.PATH = [...paths, path].join(":");
  install();
  const { run } = program(programs);
  assert.deepEqual(run, [NAME]);
  assert.equal(execFileSync(run[0], [], options), "first\n");
  env.PATH = [...paths.reverse(), path].join(":");
  assert.equal(execFileSync(run[0], [], options), "second\n");
});

test("desktop launcher preserves arguments and exit code, and stays silent when piped", t => {
  const { bin, programs, settings, install, options, env } = fixture(t);
  executable(join(bin, "gigacode"), 'printf "<%s>" "$@"\nexit 19');
  write(programs, { programs: { gigacode: { run: ["gigacode"], match: ["mine"] } } });
  install("--desktop-only", "--dry-run");
  assert.ok(!fs.existsSync(join(bin, NAME)));
  install("--desktop-only");
  assert.ok(!fs.existsSync(settings));
  const entry = program(programs);
  assert.deepEqual(entry.match, ["mine", NAME]);
  assert.deepEqual(entry.run, [NAME]);
  assert.match(install("--desktop-only").stdout, /up to date/);
  env.HC_TERMINAL_ID = "t1";
  const result = spawnSync(entry.run[0], ["a b", "$HOME", ""], options);
  assert.equal(result.status, 19, result.stderr);
  assert.equal(result.stdout, "<a b><$HOME><>");
  assert.equal(result.stderr, "");
});

test("the launcher identifies a Herdr tab before the CLI starts on a real tty", t => {
  if (!["darwin", "linux"].includes(process.platform) || !fs.existsSync("/usr/bin/script")) {
    return t.skip("requires a macOS or Linux script utility");
  }
  const { bin, env, install, options } = fixture(t);
  executable(join(bin, "gigacode"), 'test -t 1 || exit 1\nprintf "cli"\nexit 19');
  install("--desktop-only");
  const args = process.platform === "darwin"
    ? ["-q", "/dev/null", NAME] : ["-qec", NAME, "/dev/null"];
  for (const inside of [false, true]) {
    if (inside) env.HC_TERMINAL_ID = "t1";
    const result = spawnSync("/usr/bin/script", args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    assert.equal(result.status, 19, result.stderr);
    const prefix = inside ? "\x1b]7501;state=idle:app=gigacode\x1b\\" : "";
    // BSD script can echo the EOF sent on its input.
    assert.equal(result.stdout.replace(/^\^D\x08\x08/, ""), prefix + "cli");
  }
});

test("SSH install leaves Desktop alone and the launcher falls back to direct execution", t => {
  const { bin, settings, programs, profile, env, runtime, install, run } = fixture(t);
  executable(join(bin, "gigacode"), "exit 0");
  const launcher = join(bin, NAME);
  install("--hooks-only");
  fs.accessSync(launcher, fs.constants.X_OK);
  assert.ok(!fs.existsSync(programs));
  assert.ok(!fs.existsSync(join(profile, "mods")));
  const first = fs.readFileSync(settings);
  fs.chmodSync(launcher, 0o600);
  write(programs, { programs: { gigacode: { match: ["mine"] } } });
  install("--desktop-only");
  fs.accessSync(launcher, fs.constants.X_OK);
  env.PATH = runtime + ":/bin:/usr/bin";
  install("--desktop-only");
  assert.deepEqual(program(programs).run, ["gigacode"]);
  assert.deepEqual(program(programs).match, ["mine"]);
  assert.deepEqual(fs.readFileSync(settings), first);
  const second = fs.readFileSync(programs);
  install("--hooks-only");
  assert.deepEqual(fs.readFileSync(programs), second);
  assert.equal(run("Stop"), "");
});

test("an unrelated executable or symlink is never overwritten", t => {
  const { bin, programs, install } = fixture(t);
  const cli = join(bin, "gigacode");
  const launcher = join(bin, NAME);
  executable(cli, "exit 0");
  executable(launcher, "exit 42");
  install();
  assert.equal(fs.readFileSync(launcher, "utf8"), "#!/bin/sh\nexit 42\n");
  assert.deepEqual(program(programs).run, ["gigacode"]);
  fs.unlinkSync(launcher);
  fs.symlinkSync(cli, launcher);
  install();
  assert.equal(fs.readlinkSync(launcher), cli);
  assert.deepEqual(program(programs).run, ["gigacode"]);
});

test("migration replaces legacy commands in place and removes only the old default timeout", t => {
  const { settings, install, run } = fixture(t);
  const legacy = { type: "command", name: NAME, command: "python3 -I -S /old/herdr_gigacode.py" };
  const other = { type: "command", name: "other", command: "true", timeout: 3 };
  write(settings, { hooks: {
    Stop: [{ hooks: [{ ...legacy, timeout: 3 }, other] }],
    SessionStart: [{ hooks: [{ ...legacy, timeout: 7 }] }],
  } });
  install();
  const { hooks } = read(settings);
  assert.equal(hooks.Stop.length, 1);
  assert.equal(hooks.Stop[0].hooks.length, 2);
  assert.equal(hooks.Stop[0].hooks[0].timeout, undefined);
  assert.deepEqual(hooks.Stop[0].hooks[1], other);
  assert.equal(hooks.SessionStart[0].hooks[0].timeout, 7);
  for (const groups of Object.values(hooks)) {
    const hook = groups[0].hooks[0];
    assert.equal(hook.name, NAME);
    assert.ok(hook.command.includes("herdr-gigacode.cjs"));
    assert.doesNotMatch(hook.command, /python|\.py\b/);
  }
  assert.equal(run("SessionStart"), "");
  assert.match(install().stdout, /up to date/);
});

test("upgrade removes only our permission checks and registers tool start once", t => {
  const { settings, install } = fixture(t);
  const legacy = { type: "command", name: NAME, command: "/old/herdr-gigacode.cjs" };
  const other = { type: "command", name: "policy", command: "true" };
  const group = { matcher: "Shell", sequential: true, hooks: [other] };
  write(settings, { hooks: {
    PermissionRequest: [{ hooks: [legacy] }, { ...group, hooks: [legacy, other] }],
    PreToolUse: [group],
  } });
  install("--hooks-only");
  const { hooks } = read(settings);
  assert.deepEqual(hooks.PermissionRequest, [group]);
  assert.equal(hooks.PreToolUse.length, 2);
  assert.deepEqual(hooks.PreToolUse[0], group);
  assert.equal(hooks.PreToolUse[1].hooks[0].name, NAME);
  assert.equal(hooks.Notification[0].hooks[0].name, NAME);
  assert.equal(hooks.PostToolBatch[0].hooks[0].name, NAME);
  assert.match(install("--hooks-only").stdout, /up to date/);

  write(settings, { hooks: { PermissionRequest: [{ hooks: [legacy] }] } });
  install("--hooks-only");
  assert.ok(!Object.hasOwn(read(settings).hooks, "PermissionRequest"));
});

test("dry run, merge, backups and repeat install preserve settings", t => {
  const { settings, profile, programs, install } = fixture(t);
  const old = { name: "existing", type: "command", command: "true" };
  const original = JSON.stringify({ model: { name: "test" }, hooks: { Stop: [{ hooks: [old] }] } });
  fs.writeFileSync(settings, original, { mode: 0o640 });
  write(programs, { programs: { gigacode: { run: ["custom"] }, other: {} } });
  install("--dry-run");
  assert.equal(fs.readFileSync(settings, "utf8"), original);
  for (const dir of ["assets", "mods"]) assert.ok(!fs.existsSync(join(profile, dir)));
  assert.deepEqual(fs.readdirSync(dirname(settings)), ["settings.json"]);

  install();
  const table = read(programs).programs;
  assert.deepEqual(table.other, {});
  assert.deepEqual(table.gigacode.run, ["custom"]);
  assert.ok(fs.existsSync(join(profile, table.gigacode.icon)));
  const { model, hooks } = read(settings);
  assert.deepEqual(model, { name: "test" });
  assert.deepEqual(hooks.Stop[0].hooks, [old]);
  assert.deepEqual(Object.keys(hooks).sort(), Object.keys(STATES).sort());
  for (const groups of Object.values(hooks)) {
    const [hook] = groups.at(-1).hooks;
    assert.equal(hook.name, NAME);
    assert.equal(hook.type, "command");
    assert.equal(hook.timeout, undefined);
  }
  assert.ok(fs.existsSync(join(dirname(settings), "hooks", "herdr-gigacode.cjs")));
  assert.match(install().stdout, /up to date/);
  const backups = fs.readdirSync(dirname(settings)).filter(name => name.startsWith(NAME + "-backup-"));
  assert.equal(backups.length, 1);
  const backup = join(dirname(settings), backups[0], "settings.json");
  assert.equal(fs.readFileSync(backup, "utf8"), original);
  assert.equal(fs.statSync(settings).mode & 0o777, fs.statSync(backup).mode & 0o777);
});

test("invalid settings and conflicting options leave both profiles untouched", t => {
  const { settings, programs, bin, invoke } = fixture(t);
  executable(join(bin, "gigacode"), "exit 0");
  for (const broken of ["{", "[]", '{"hooks":{"SessionStart":{}}}']) {
    fs.writeFileSync(settings, broken);
    const result = invoke();
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(settings), result.stderr);
    assert.equal(fs.readFileSync(settings, "utf8"), broken);
    assert.ok(!fs.existsSync(programs));
    assert.ok(!fs.existsSync(join(bin, NAME)));
  }
  write(settings, {});
  assert.notEqual(invoke("--hooks-only", "--desktop-only").status, 0);
  assert.notEqual(invoke("--unknown").status, 0);
  assert.ok(!fs.existsSync(programs));
  assert.deepEqual(read(settings), {});
});
