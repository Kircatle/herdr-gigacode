# GigaCode for Herdr

Launch your installed GigaCode CLI from the **+** menu or the command palette. Follow the session in **Agents** to see when GigaCode is working, needs permission or has a response ready. Keep your current layout and shortcuts.

![GigaCode for Herdr](preview.png)

## What you see

- On the left of the preview, **GigaCode** appears under **Start an agent** in the **+** menu. Its purple and blue icon also appears on the tab, in the pane header and beside each session.
- On the right, **Agents** groups sessions by status. Each row shows the icon, space, session title, elapsed time and status mark. The Atlas sessions are fictional. The preview uses Workbench, but the mod also works in the default Herdr layout.
- **GigaCode launcher** in the command palette opens a 360 px wide dialog. Use the theme's popover background, 13 px text, 16 px padding and a 12 px gap between rows. The header shows the 18 px icon when available, a semibold title and a dim Esc hint.
- Below the header, show a 32 px tall button with **Start in a new tab** on the left and **Enter** on the right. Use the theme's solid button colors, 6 px corner radius and 10 px horizontal padding. While checking availability or explaining a missing CLI, show muted text in its place.

## How it behaves

- Choose **+ → GigaCode** to open a tab in the active space. The palette dialog first checks the CLI on that space's machine. Hovering over the button shows a pointer and reduces opacity to 88%. Click it or press Enter to launch. Esc closes the dialog. Enter does nothing while the button is unavailable.
- **Idle** shows a gray ring when the session is ready. Sending a prompt moves it to **Working** with an amber spinner.
- **Needs you** shows a red exclamation mark for a permission request or question. The spinner returns when work resumes.
- **Done** shows a blue dot when a response finishes in another tab. Returning to the session moves it to **Idle**. Exiting clears the status. These colors follow Herdr's theme.
- Sessions started from a Herdr terminal also report status when the CLI supports hooks. No model requests or permission decisions are made by the integration.

## Built from

### Install this package

The [mod folder](mods/herdr-gigacode) contains everything needed for installation. Run the [installer](mods/herdr-gigacode/install.js) from that folder to configure the menu, icon and CLI hooks. If you already copied the folder into the Herdr profile, run the installer there.

1. Read the active Herdr profile's `AGENTS.md` and any `AGENTS.local.md`. Inspect the checkout before writing to the profile. Tell the user what will run and which files will change. The installer reads and merges the Herdr and GigaCode settings. The launcher runs the local CLI. The status hook runs on Node.js, writes local state and can call `ps`, `hc get` or `herdr`. These helpers make no network requests. Herdr can check a remote space through its existing connection. GigaCode uses its own service when the user runs it.
2. Check `command -v gigacode` in the target environment. Use the user's existing CLI and profile variables. On macOS or Linux, change into `mods/herdr-gigacode/` and run `sh run-node install.js --dry-run`. Review the paths, then run `sh run-node install.js`. The [runtime helper](mods/herdr-gigacode/run-node) finds GigaCode's bundled Node.js or uses `node` on `PATH`. Prefer a runtime with built-in SQLite. The installer copies `mod.json` and `main.js` into the profile if needed, updates existing hook commands in place and backs up changed files. Leave the recipe, preview and checkout outside the profile.
3. For a Desktop-only install or a CLI without hooks, use `--desktop-only`. For TUI or a remote CLI host, use `--hooks-only` on the CLI machine. See [other setups](README.md#other-setups) for SSH and Windows. Keep any existing hook restrictions in effect.
4. For Desktop, check the installed mod in the same environment. Substitute the actual mod folder name if it changed. Report the paths changed, backups and any unavailable features. No Workbench checkout, layout switch or new key binding is needed.

```sh
profile="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
herdr-app check "$profile/mods/herdr-gigacode"
```

Run `sh run-node --test` from `mods/herdr-gigacode/` to exercise simulated hook events without contacting a model.

### Components

- In `mods/herdr-gigacode/mod.json`, set `place` to `none`, use a dialog overlay and register **GigaCode launcher** with `mod.open` and `args.name` set to `herdr-gigacode`. Herdr's existing menu, tabs and Agents panel read the same program entry.
- In `main.js`, focus the dialog and get the active space from `spaces()`. Skip the lookup during `checking()`. Otherwise call `knownAgents({ on: space?.machine })` and find the entry with key `gigacode`. Show a setup hint if the entry is missing, the missing executable if unavailable, or a retry hint if the lookup fails.
- On launch, call `closeOverlay(props().overlay)` before `run("tab.new", { space: space?.id, argv: entry.run })`. Esc only closes the overlay. Consume both keys in the dialog.
- Merge `programs.gigacode` from [programs.json](mods/herdr-gigacode/programs.json) into the profile. Copy the [icon](mods/herdr-gigacode/assets/herdr-gigacode/gigacode.svg) to `assets/herdr-gigacode/gigacode.svg` under the profile root. Preserve its colors with `tint` set to false.
- When `~/.local/bin` is on `PATH` and the name is available, install the [launcher](mods/herdr-gigacode/herdr-gigacode) there. Use `herdr-gigacode` in `run` and `match`. The launcher reports `app=gigacode` over OSC 7501 before executing `gigacode` from `PATH`. Keep direct launch as the fallback and preserve custom commands.
- Install the [hook](mods/herdr-gigacode/herdr-gigacode.cjs) alongside `herdr-gigacode-node`, a copy of `run-node`, in the CLI's hooks directory. Merge the ten command hooks below into `settings.json` under the name `herdr-gigacode`. Read JSON from stdin and keep stdout silent.

### Status events

| GigaCode event | Herdr status |
| --- | --- |
| `SessionStart` | `idle` unless the source is `compact`, which leaves the status alone |
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse` | `working` |
| `PostToolUseFailure` | `idle` on interruption, otherwise `working` |
| `PostToolBatch` | `working` after a completed group, or `idle` if all calls were cancelled and no other tool is running |
| `Notification` | `blocked` for `permission_prompt` or `elicitation_dialog`. Only accept `idle_prompt` after `working` or `blocked` |
| `Stop`, `StopFailure` | `done` and `error` respectively |
| `SessionEnd` | `idle` for a conversation reset, otherwise `clear` |

For Desktop, send OSC 7501 with `state=<status>:app=gigacode` to the controlling terminal. On exit send just `state=clear`. For Herdr TUI use `herdr pane report-agent` and `release-agent`. The TUI maps completion to idle and errors to blocked.

## Watch out

- Resolve the Desktop profile from `HERDR_APP_HOME`, then `$XDG_CONFIG_HOME/herdr-app`, then `~/.config/herdr-app`. Resolve the CLI directory from `GIGACODE_HOME`, then `QWEN_HOME`, then `~/.gigacode`.
- If the installer reports an occupied mod folder, preserve it. Copy the new mod to a free name, change the palette entry's `args.name` in that copy to match, then check that folder. Preserve unrelated programs, hooks and settings.
- Never map all Node.js processes or scripts named `cli.js` to GigaCode. Direct CLI launches may briefly show Node until `SessionStart`. Use the installed CLI version and its default hook timeout.
- For an active turn, defer `idle_prompt` by 600 ms outside the SQLite transaction. Discard it if another event updated that terminal or any tool is still running there. Track running tool IDs per terminal from `PreToolUse` through `PostToolUse` or `PostToolUseFailure`. Clear them on a new turn, stop, interruption or session reset. A new `PreToolUse` with an ID may resume work after an accepted `idle_prompt`. Report explicit stops and interruptions immediately.
- Ignore internal suggestions, subagent events and events outside Herdr. A late tool event cannot restart a completed turn. Store only identifiers, the latest timestamp and status in SQLite. Reject stale events before updating the terminal under the same lock. On `idle_prompt`, retry a missed result if `hc get` confirms the same GigaCode terminal is still busy. Without SQLite, only accept idle notifications confirmed by the local core.
- GigaCode may skip individual tool hooks when a question is cancelled. Use the final `tool_calls` in `PostToolBatch` to release the alert. Match calls by `tool_call_id` when available because the batch uses different `tool_use_id` values. Ignore dialog notifications after a final result and give the answer priority when its timestamp matches the notification.
- On upgrade, remove only the integration's own `PermissionRequest` command. Show **Needs you** on `permission_prompt` or `elicitation_dialog` notifications and resume **Working** at `PreToolUse`. Reload hooks in open sessions with `/hooks` or start a new session.

## Done when

- The installed mod passes Herdr's check. The profile contains the GigaCode program entry and its icon. With the CLI available, **+ → GigaCode** and **GigaCode launcher** both offer a new tab.
- Esc leaves the tab count unchanged. Enter opens one tab on the active space's machine when the CLI is available.
- With hooks enabled, the [session states](README.md#check-the-integration) follow the CLI and clear on exit. A late idle notification leaves a completed response marked **Done**.
- Repeating the dry run with the same options reports no pending changes. Existing programs, hooks, layouts and shortcuts remain available.
