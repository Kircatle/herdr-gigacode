# <img src="mods/herdr-gigacode/assets/herdr-gigacode/gigacode.svg" width="32" height="32" alt=""> GigaCode for Herdr

> This is an **unofficial integration** of GigaCode CLI with Herdr.

Launch **GigaCode CLI** from **+ → GigaCode** in Herdr Desktop. The tab shows when GigaCode is working. The **Agents** panel tells you when it needs permission or has finished a response.

![A GigaCode tab in Herdr with a prompt to add tests for route calculations in the Atlas project.](docs/screenshots/workspace.png)

*The screenshot uses the [Herdr Workbench](https://github.com/Kircatle/herdr-workbench) layout. Atlas, the terminal contents and the agent sessions are fictional.*

**The integration works with the default Herdr Desktop layout.** It includes the [icon](mods/herdr-gigacode/assets/herdr-gigacode/gigacode.svg), [menu entry](mods/herdr-gigacode/programs.json), [launcher](mods/herdr-gigacode/herdr-gigacode) and [status hook](mods/herdr-gigacode/herdr-gigacode.cjs). You can also use the hooks in Herdr TUI or with `hc`.

## Installation

### Install with a coding agent

Paste this one line into a coding agent that can access your Herdr profile and run local commands.

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/Kircatle/herdr-gigacode
```

The [recipe](RECIPE.md) guides the agent through installing the palette mod, menu entry, icon and GigaCode hooks. It keeps your layout and shortcuts. If you use a custom Herdr profile, replace the path to `AGENTS.md` in the prompt.

### Requirements

For a full install on macOS or Linux, you need a working GigaCode CLI. The installer and status hook use Node.js built-ins. No Python or npm packages are required.

The [runtime helper](mods/herdr-gigacode/run-node) uses the Node.js runtime bundled with GigaCode when available and falls back to `node` on `PATH`. If your CLI distribution doesn't bundle Node.js, use a current Node.js release with [built-in SQLite](https://nodejs.org/api/sqlite.html). SQLite keeps delayed notifications from overwriting newer status updates.

**Herdr can launch any installed version of GigaCode CLI.** The launcher looks up `gigacode` on the current machine's `PATH` each time you start a session. Run `command -v gigacode` in a Herdr terminal to check which executable your shell finds. Live status depends on the hook events your version supports.

### Install from a terminal

The [mod folder](mods/herdr-gigacode) contains the entire integration. If you already have that folder, open it in a terminal and run just the last command below.

For the GigaCode name and icon to appear as soon as the tab opens, make sure `~/.local/bin` is on your shell's `PATH` before installing.

```sh
git clone https://github.com/Kircatle/herdr-gigacode.git
cd herdr-gigacode/mods/herdr-gigacode
sh run-node install.js
```

If you already have Node.js on your `PATH`, you can also run `node install.js`. Choose **+ → GigaCode** or open **GigaCode launcher** in the command palette and press Enter. The installer copies everything it needs, so you can move or delete the checkout afterward.

### Other setups

Run the following commands from `mods/herdr-gigacode/` on the target machine. Add `--dry-run` to any install command to preview changes without writing files.

| Setup | Command |
| --- | --- |
| Desktop menu, palette launcher and icon without CLI hooks | `sh run-node install.js --desktop-only` |
| Herdr TUI (`herdr`) or herdr-core (`hc`) | `sh run-node install.js --hooks-only` |
| GigaCode on an SSH host | Run `sh run-node install.js --desktop-only` locally. Copy the mod folder to the remote host and run `sh run-node install.js --hooks-only` there. |

`--desktop-only` leaves your GigaCode settings untouched. On native Windows, use `node install.js --desktop-only` in PowerShell. Status hooks require macOS or Linux.

`--hooks-only` leaves the Desktop profile untouched. It also installs the launcher for SSH when available. If your local `programs.json` uses `"run": ["herdr-gigacode"]`, check that `command -v herdr-gigacode` succeeds on the remote host. To launch the CLI directly on every machine, set `"run": ["gigacode"]` in the local profile.

### Add the menu entry manually

Herdr resolves the icon path relative to its Desktop profile. From `mods/herdr-gigacode/`, copy the icon into the profile.

```sh
profile="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
mkdir -p "$profile/assets/herdr-gigacode"
cp assets/herdr-gigacode/gigacode.svg "$profile/assets/herdr-gigacode/"
```

Merge the `gigacode` entry from [programs.json](mods/herdr-gigacode/programs.json) into the `programs` object in `$profile/programs.json`. If the file doesn't exist, copy the entire file. Keep `"tint": false` to preserve the icon's gradient. For live status, also run `sh run-node install.js --hooks-only`.

## Check the integration

1. Choose **+ → GigaCode** or run `gigacode` in a Herdr terminal. Look for the session in **Agents**.
2. Send a short prompt. The tab shows a progress indicator while GigaCode works. If it asks for permission, the session moves to **Needs you**.
3. Switch to another tab before the response finishes. In Desktop, the session moves to **Done** when the response is ready and back to **Idle** when you return.
4. To check the status from another Desktop terminal, run `hc ls --json`. The session's `status.app` should be `gigacode`. The status clears when you exit the CLI.

<img src="docs/screenshots/menu-and-agents.png" width="566" alt="The launch menu highlights GigaCode. The Agents panel shows four demo sessions under Needs you, Done, Working and Idle.">

### How GigaCode events map to status

| GigaCode event | herdr-core status |
| --- | --- |
| Session starts, resumes or resets with `/clear` | `idle` |
| You send a prompt, a tool starts (`PreToolUse`) or GigaCode continues after a tool call | `working` |
| GigaCode signals a permission or input dialog (`permission_prompt` or `elicitation_dialog`) | `blocked` |
| A group of tools finishes (`PostToolBatch`) | `working` while GigaCode processes results, or `idle` if every call was cancelled and no other tool is running |
| A response finishes | `done` |
| A response fails (`StopFailure`) | `error` |
| A tool call is interrupted or the CLI returns to the prompt without a `Stop` event | `idle` |
| The session ends | Status cleared |

GigaCode can run a `PermissionRequest` check even when no dialog opens. Herdr waits for the dialog notification before showing **Needs you**. After approval, `PreToolUse` switches the status back to **Working** when execution starts. If the CLI skips that event, the tool result can still restore **Working**.

For several questions in one group, **Needs you** stays visible until you finish choosing answers. GigaCode can skip individual tool events when you cancel a question. On versions that support `PostToolBatch`, the group result clears the alert even in that case. A delayed question notification cannot reopen a finished turn.

GigaCode can return to the input box between tool calls. The hook waits 600 ms before accepting `idle_prompt` and discards it if another status event arrived for that terminal or a tool is still running. If a retry starts after that wait, its `PreToolUse` event with a tool ID restores **Working**. A command such as `sleep 30` stays **Working** for the whole wait. Permission dialogs, explicit interruptions and completed responses take effect immediately.

Once a turn ends, late tool results and internal follow-up suggestions leave the status alone. When the CLI returns to the input box, the hook can check the terminal's status with `hc get` and repeat a missed completion report. The check uses the local core socket.

In Desktop, the hook sends an OSC 7501 escape sequence to the session's terminal. In Herdr TUI, it calls `herdr pane report-agent` and `herdr pane release-agent`. The TUI uses `idle` for completion and `blocked` for errors. The integration reports status only. It leaves commands, permissions and model responses unchanged and doesn't display usage limits.

## What the installer changes

- **Command palette.** The [Herdr mod](mods/herdr-gigacode) adds **GigaCode launcher** without docking a panel. The installer preserves an existing mod folder with different contents. If the name is taken, follow the [recipe](RECIPE.md#watch-out) to install the new mod under a free name.
- **Desktop profile.** The installer adds GigaCode to Herdr's [program table](https://github.com/herdrdev/herdr-app/blob/v0.1.21/defaults/AGENTS.md#programs-programsjson) and copies the icon to `assets/herdr-gigacode/gigacode.svg` inside the profile. It upgrades the previous monochrome icon and preserves custom launch commands and icons at other paths.
- **Launcher.** On macOS and Linux, the installer copies `herdr-gigacode` to `~/.local/bin` when that directory is on `PATH`, `gigacode` is available and the launcher name is free. It updates the default menu command and adds `herdr-gigacode` to `match`. Otherwise, the menu runs `gigacode` directly. The CLI itself and Herdr's rules for identifying Node.js stay unchanged.
- **GigaCode settings.** The installer merges command hooks named `herdr-gigacode` into `~/.gigacode/settings.json`. It copies `herdr-gigacode.cjs` and the `herdr-gigacode-node` runtime helper into `~/.gigacode/hooks/`. It preserves other settings and hooks. Running the installer again won't duplicate the hooks.
- **Backups.** Before replacing a file, the installer saves a copy in a neighboring `herdr-gigacode-backup-…` directory and prints its path.

Use the same environment variables for installation and for running Herdr and GigaCode. The installer uses the first available path in each row.

| Profile | Search order |
| --- | --- |
| Herdr Desktop | `HERDR_APP_HOME` → `$XDG_CONFIG_HOME/herdr-app` → `~/.config/herdr-app` |
| GigaCode CLI | `GIGACODE_HOME` → `QWEN_HOME` → `~/.gigacode` |

### Privacy

The hook reads events from standard input. It exits immediately outside Herdr and ignores subagent events that include an `agent_id`. In `hooks/herdr-gigacode.sqlite3` under the GigaCode settings directory, it keeps terminal and session identifiers, a timestamp and the latest state per terminal. It also tracks the IDs of running tools until they finish or the turn ends. The hook never stores or transmits prompts, commands, responses or tool output.

## Troubleshooting

- **GigaCode is missing from the menu.** Run `command -v gigacode` in the affected space. The launcher needs an executable on `PATH`. A shell alias alone won't work. If the menu uses `herdr-gigacode`, check that command too. Reopen the menu after a minute. Herdr reports configuration errors in `programs.error` next to `programs.json`.
- **The tab briefly says Node.** The `herdr-gigacode` launcher identifies the tab before Node.js starts. Run it directly in a Desktop terminal or add `~/.local/bin` to `PATH` and rerun `sh run-node install.js --desktop-only` to update the menu. Running `gigacode` directly can show **Node** until the first `SessionStart` event.
- **The CLI starts but the status doesn't change.** Check the hook list with `/hooks` in GigaCode. Hooks are disabled when `"disableAllHooks": true` is set or when the CLI runs with `--safe-mode` or `--bare`. If your organization restricts hooks, contact your administrator. Desktop terminals need `HC_TERMINAL_ID`. The TUI needs both `HERDR_PANE_ID` and `HERDR_SOCKET_PATH`.
- **Working stays visible after a response or cancellation.** The hook uses `idle_prompt` as a fallback for a missing stop event. If the CLI sends neither event, the next prompt or exiting GigaCode updates the status. Reopening the Herdr window reconnects to the same terminal. To refresh a session that was already stuck before the update, reopen that GigaCode session from the CLI's session picker.
- **Delayed notifications change the status.** Run `sh run-node -p "process.versions.sqlite"` from `mods/herdr-gigacode/`. Without SQLite, the hook can still use `hc get` to check a timestamped idle notification against the live terminal, but can't check the session history or track running tools.

## Update or uninstall

**Update the integration.** Run `git pull --ff-only` in your checkout, then repeat the installation from `mods/herdr-gigacode/` with the same flags. For SSH, update both machines. To refresh just the Desktop icon and launcher, run `sh run-node install.js --desktop-only`. If you update GigaCode itself, you only need to reinstall the integration if the CLI's settings directory changes.

The hook update removes the integration's old `PermissionRequest` command and adds `PreToolUse` and `PostToolBatch`. In an open GigaCode session, run `/hooks` to reload the settings or start a new session. CLI versions that don't report dialog notifications won't show **Needs you** for permission checks.

**Upgrading from the Python version?** Run `sh run-node install.js` (or use `--hooks-only` on a remote host) and start a new GigaCode session. The installer updates the existing commands in place and keeps the SQLite history. The old script can stay on disk for sessions that are still open. The installer also removes the old `"timeout": 3` setting from this integration's hooks so each CLI version uses its own default.

**Uninstall the integration.** Close GigaCode, then follow these steps on each machine where you installed it.

1. In the CLI settings, remove only the command hooks named `herdr-gigacode` and any groups this leaves empty.
2. In the Desktop profile, remove `programs.gigacode` from `programs.json`. If the entry existed before installation, restore its previous values from the backup.
3. Remove the installed hook script, runtime helper, SQLite database, icon, `mods/herdr-gigacode/` folder in the Desktop profile and `~/.local/bin/herdr-gigacode` launcher if the installer created them.

## Tests

Run `sh run-node --test` from `mods/herdr-gigacode/` to test installation and event handling in temporary profiles. The tests run without model access. They cover switching between CLI executables on `PATH` and using the installed launcher, icon and hook after deleting the source checkout.

Manual checks on macOS covered status changes with simulated events in herdr-core 0.1.23 and Herdr TUI 0.9.5, plus the GigaCode menu entry and icon in a clean Herdr Desktop 0.1.21 profile. Linux and a full session with a live model remain untested.

## Icon credits

The icon comes from `extension/assets/icons/gigacode-light.svg` in version 26.11.92 of the [official GigaCode extension for VS Code](https://gitverse.ru/features/gigacode/install/). The light and dark variants in that release are identical. This integration is an independent project.
