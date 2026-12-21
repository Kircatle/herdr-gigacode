"use strict";

// Install the Herdr Desktop entry and the GigaCode command hooks independently.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { parseArgs, isDeepStrictEqual } = require("node:util");
const { STATES } = require("./herdr-gigacode.cjs");

const NAME = "herdr-gigacode";
const home = os.homedir();
const bin = path.join(home, ".local", "bin");
const env = process.env;
const source = file => fs.readFileSync(path.join(__dirname, file));
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const directory = value => path.resolve(value.replace(/^~(?=\/|$)/, () => home));
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

function load(file) {
  if (!fs.existsSync(file)) return {};
  const raw = fs.readFileSync(file, "utf8");
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON in ${file}`);
  }
  if (!isObject(data)) throw new Error(`Expected a JSON object in ${file}`);
  return data;
}

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function addLauncher(files) {
  if (process.platform === "win32") return false;
  const dirs = (env.PATH || "").split(path.delimiter).map(dir => path.resolve(dir));
  const which = name => dirs.map(dir => path.join(dir, name)).find(executable);
  if (!which("gigacode")) return false;
  if (!dirs.includes(bin)) {
    console.warn(`Note: ${bin} is not on PATH. Keeping direct launch.`);
    return false;
  }
  const file = path.join(bin, NAME);
  const existing = which(NAME);
  const info = stat(file);
  const marker = "#!/usr/bin/env sh\n# Managed by herdr-gigacode.\n";
  if ((existing && existing !== file) ||
      (info && (!info.isFile() || !fs.readFileSync(file, "utf8").startsWith(marker)))) {
    console.warn(`Warning: ${NAME} is already in use. Keeping direct launch.`);
    return false;
  }
  files.set(file, source(NAME));
  return true;
}

function addPalette(files, profile) {
  const folder = path.join(profile, "mods", NAME);
  const manifest = path.join(folder, "mod.json");
  const view = path.join(folder, "main.js");
  const json = source("mod.json");
  const js = source("main.js");
  // Only upgrade the original palette with the old installer hint. Preserve local edits.
  if (stat(folder)) {
    const original = stat(folder).isDirectory() && stat(manifest)?.isFile() && stat(view)?.isFile()
      && json.equals(fs.readFileSync(manifest));
    const current = original && fs.readFileSync(view);
    if (current && js.equals(current)) return;
    if (!current || createHash("sha256").update(current).digest("hex") !==
        "eb6270d131b70cfd6fcfc6123ebeb586619682113c6e26dedd2f0a6efc0ab335") {
      console.warn(`Warning: keeping existing ${folder}. Install the palette mod under a free name.`);
      return;
    }
  }
  files.set(manifest, json);
  files.set(view, js);
}

function addDesktop(files) {
  const profile = directory(env.HERDR_APP_HOME || path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "herdr-app"));
  const file = path.join(profile, "programs.json");
  const config = load(file);
  if (config.programs === undefined) config.programs = {};
  const programs = config.programs;
  if (!isObject(programs) || (programs.gigacode !== undefined && !isObject(programs.gigacode))) {
    throw new Error(`Expected objects for programs and programs.gigacode in ${file}`);
  }
  const defaults = load(path.join(__dirname, "programs.json")).programs.gigacode;
  const entry = programs.gigacode = { ...defaults, ...programs.gigacode };
  if (isDeepStrictEqual(entry.run, defaults.run) || isDeepStrictEqual(entry.run, [NAME])) {
    const aliases = entry.match === undefined ? [] : entry.match;
    if (!Array.isArray(aliases)) throw new Error(`Expected a list for programs.gigacode.match in ${file}`);
    if (addLauncher(files)) {
      entry.run = [NAME];
      if (!aliases.includes(NAME)) entry.match = [...aliases, NAME];
    } else if (entry.run[0] === NAME) {
      entry.run = defaults.run;
      if (aliases.includes(NAME)) {
        entry.match = aliases.filter(alias => alias !== NAME);
        if (!entry.match.length) delete entry.match;
      }
    }
  }
  if (entry.icon === defaults.icon) {
    entry.tint = defaults.tint;
    if (entry.tile === "#087B63") entry.tile = defaults.tile;
  }
  files.set(path.join(profile, defaults.icon), source(defaults.icon));
  files.set(file, encode(config));
  addPalette(files, profile);
}

function addHooks(files) {
  const cli = directory(env.GIGACODE_HOME || env.QWEN_HOME || path.join(home, ".gigacode"));
  const file = path.join(cli, "settings.json");
  const config = load(file);
  if (config.disableAllHooks) console.warn(`Warning: disableAllHooks is set in ${file}. Status hooks will not run.`);
  if (config.hooks === undefined) config.hooks = {};
  if (!isObject(config.hooks)) throw new Error(`Expected a hooks object in ${file}`);

  const runner = path.join(cli, "hooks", `${NAME}-node`);
  const script = path.join(cli, "hooks", `${NAME}.cjs`);
  const command = `/bin/sh ${quote(runner)} --no-warnings ${quote(script)}`;
  const managed = hook => hook?.name === NAME && hook.type === "command";
  // Retire the pre-dialog check without touching other permission handlers.
  const checks = config.hooks.PermissionRequest;
  if (Array.isArray(checks) && checks.length) {
    config.hooks.PermissionRequest = checks.filter(group => {
      if (!Array.isArray(group?.hooks) || !group.hooks.some(managed)) return true;
      group.hooks = group.hooks.filter(hook => !managed(hook));
      return group.hooks.length > 0;
    });
    if (!config.hooks.PermissionRequest.length) delete config.hooks.PermissionRequest;
  }

  for (const name of Object.keys(STATES)) {
    if (config.hooks[name] === undefined) config.hooks[name] = [];
    const groups = config.hooks[name];
    if (!Array.isArray(groups)) throw new Error(`Expected a hook list for ${name} in ${file}`);
    let found = false;
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) throw new Error(`Expected a hooks list in each ${name} group in ${file}`);
      for (const hook of group.hooks) {
        if (!managed(hook)) continue;
        hook.command = command;
        // Older installs supplied 3 seconds, which some CLI versions interpreted as 3 ms.
        if (hook.timeout === 3) delete hook.timeout;
        found = true;
      }
    }
    if (!found) groups.push({ hooks: [{ name: NAME, type: "command", command }] });
  }
  files.set(runner, source("run-node"));
  files.set(script, source(`${NAME}.cjs`));
  files.set(file, encode(config));
}

function writeAtomic(file, data, mode) {
  const target = stat(file)?.isSymbolicLink() ? fs.realpathSync(file) : file;
  const folder = path.dirname(target);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const temp = path.join(folder, `.${NAME}-${randomUUID()}`);
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
      if (process.platform !== "win32") fs.fchmodSync(fd, mode);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
  } catch (error) {
    fs.unlinkSync(temp);
    throw error;
  }
}

function apply(files, dryRun) {
  const changes = [];
  for (const [file, data] of files) {
    const exists = fs.existsSync(file);
    const launcher = file === path.join(bin, NAME);
    if (exists && data.equals(fs.readFileSync(file)) && (!launcher || executable(file))) continue;
    const mode = launcher ? 0o700 : exists ? fs.statSync(file).mode & 0o777 : 0o600;
    changes.push({ file, data, exists, mode });
  }
  if (!changes.length) return console.log("GigaCode integration is up to date.");
  if (dryRun) {
    for (const { file } of changes) console.log(`Would update ${file}`);
    return;
  }

  for (const { file, exists } of changes) {
    if (!exists) continue;
    const backup = fs.mkdtempSync(path.join(path.dirname(file), `${NAME}-backup-`));
    const copy = path.join(backup, path.basename(file));
    fs.copyFileSync(file, copy);
    console.log(`Backup: ${copy}`);
  }
  for (const { file, data, mode } of changes) {
    writeAtomic(file, data, mode);
    console.log(`Updated ${file}`);
  }
}

function main() {
  const { values } = parseArgs({ options: {
    "hooks-only": { type: "boolean" },
    "desktop-only": { type: "boolean" },
    "dry-run": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  } });
  if (values.help) {
    console.log(`Usage: node install.js [--desktop-only | --hooks-only] [--dry-run]
--desktop-only  Install the Herdr menu, palette launcher and icon without hooks
--hooks-only    Install hooks and the SSH launcher without Desktop files
--dry-run       List changes without writing files`);
    return;
  }
  if (values["hooks-only"] && values["desktop-only"]) throw new Error("Choose only one install mode.");
  if (process.platform === "win32" && !values["desktop-only"]) {
    throw new Error("Status hooks require macOS or Linux. Use --desktop-only for the launcher.");
  }
  // Validate both configurations before backing up or writing any files.
  const files = new Map();
  if (values["hooks-only"]) addLauncher(files);
  else addDesktop(files);
  if (!values["desktop-only"]) addHooks(files);
  apply(files, values["dry-run"]);
}

try {
  main();
} catch (error) {
  console.error(`Installation stopped: ${error.message}`);
  process.exitCode = 1;
}
