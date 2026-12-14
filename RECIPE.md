# GigaCode for Herdr

Start the GigaCode CLI already installed on this machine from the **+** menu or the command palette. Keep the GigaCode icon on the tab during startup and follow the session in **Agents**. The integration fits the current layout and works with a stock Herdr Desktop profile.

![GigaCode for Herdr](preview.png)

## What you see

- **+ → GigaCode** shows the original purple and blue gradient icon. The tab, pane header and agent row use the same icon. Herdr supplies the type, spacing and colors for each surface.
- **GigaCode launcher** in the command palette opens a 360 px dialog. The header has an 18 px icon, the name and an Esc hint. Below it is a 32 px launch button or a message explaining why the CLI is unavailable.
- The preview shows the menu and **Agents** side by side with fictional sessions in Workbench. The default layout has the same integration. Keep the user's current layout and key bindings.

## How it behaves

- The **+** menu opens GigaCode in a new tab. In the palette dialog, click **Start in a new tab** or press Enter. Esc dismisses the dialog. Opening it checks availability without starting a session.
- **Working** shows progress while the CLI handles a prompt. **Needs you** signals a permission request or a question. **Done** marks a completed response in another tab. Returning to the session moves it to **Idle**. Exiting clears the status.
- Sessions started from a Herdr terminal also report status when the CLI supports hooks. No model requests or permission decisions are made by the integration.

## Built from

### Install this package

The [mod folder](mods/herdr-gigacode) contains everything needed for installation. Run the [installer](mods/herdr-gigacode/install.js) from that folder to configure the menu, icon and CLI hooks. If you already copied the folder into the Herdr profile, run the installer there.

1. Read the active Herdr profile's `AGENTS.md` and any `AGENTS.local.md`. Inspect the checkout before writing to the profile. Tell the user what will run and which files will change. The installer reads and merges the Herdr and GigaCode settings. The launcher runs the local CLI. The status hook runs on Node.js, writes local state and can call `ps` or `herdr`. These helpers make no network requests. Herdr can check a remote space through its existing connection. GigaCode uses its own service when the user runs it.
2. Check `command -v gigacode` in the target environment. Use the user's existing CLI and profile variables. On macOS or Linux, change into `mods/herdr-gigacode/` and run `sh run-node install.js --dry-run`. Review the paths, then run `sh run-node install.js`. The [runtime helper](mods/herdr-gigacode/run-node) finds GigaCode's bundled Node.js or uses `node` on `PATH`. Prefer a runtime with built-in SQLite. The installer copies `mod.json` and `main.js` into the profile if needed, updates existing hook commands in place and backs up changed files. Leave the recipe, preview and checkout outside the profile.
3. For a Desktop-only install or a CLI without hooks, use `--desktop-only`. For TUI or a remote CLI host, use `--hooks-only` on the CLI machine. See [other setups](README.md#other-setups) for SSH and Windows. Keep any existing hook restrictions in effect.
4. For Desktop, check the installed mod in the same environment. Substitute the actual mod folder name if it changed. Report the paths changed, backups and any unavailable features. No Workbench checkout, layout switch or new key binding is needed.

```sh
profile="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
herdr-app check "$profile/mods/herdr-gigacode"
```

Run `sh run-node --test` from `mods/herdr-gigacode/` to exercise simulated hook events without contacting a model.

### Components

- `mods/herdr-gigacode/mod.json` sets `place` to `none` and registers `mod.open` in the palette. `main.js` uses `knownAgents` for the active space's machine and passes the GigaCode entry's `run` array to `tab.new`. Herdr's existing menu, tabs and Agents panel read the same program entry.
- Merge `programs.gigacode` from [programs.json](mods/herdr-gigacode/programs.json) into the profile. Copy the [icon](mods/herdr-gigacode/assets/herdr-gigacode/gigacode.svg) to `assets/herdr-gigacode/gigacode.svg` under the profile root. Preserve its colors with `tint` set to false.
- When `~/.local/bin` is on `PATH` and the name is available, install the [launcher](mods/herdr-gigacode/herdr-gigacode) there. Use `herdr-gigacode` in `run` and `match`. The launcher reports `app=gigacode` over OSC 7501 before executing `gigacode` from `PATH`. Keep direct launch as the fallback and preserve custom commands.
- The [hook](mods/herdr-gigacode/herdr-gigacode.cjs) reads JSON events on stdin. Install it alongside `herdr-gigacode-node`, a copy of `run-node`, in the CLI's hooks directory. Register its command in `settings.json` for the events in `STATES`. Report idle, working, blocked, done, error or clear to the current terminal. In Herdr TUI use `herdr pane report-agent` and `release-agent`. Ignore subagent events and keep only the latest identifiers, timestamp and status per terminal in SQLite. Without SQLite, report explicit events and ignore idle notifications.

## Watch out

- Resolve the Desktop profile from `HERDR_APP_HOME`, then `$XDG_CONFIG_HOME/herdr-app`, then `~/.config/herdr-app`. Resolve the CLI directory from `GIGACODE_HOME`, then `QWEN_HOME`, then `~/.gigacode`.
- If the installer reports an occupied mod folder, preserve it. Copy the new mod to a free name, change the palette entry's `args.name` in that copy to match, then check that folder. Preserve unrelated programs, hooks and settings.
- Never map all Node.js processes or scripts named `cli.js` to GigaCode. Direct CLI launches may briefly show Node until `SessionStart`. Use the installed CLI version and its default hook timeout.

## Done when

- The installed mod passes Herdr's check. The profile contains the GigaCode program entry and its icon. With the CLI available, **+ → GigaCode** and **GigaCode launcher** both offer a new tab.
- With hooks enabled, the [session states](README.md#check-the-integration) follow the CLI and clear on exit.
- Repeating the dry run with the same options reports no pending changes. Existing programs, hooks, layouts and shortcuts remain available.
