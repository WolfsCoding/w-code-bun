# Command line and background service

`w-code` runs W Code without its window and manages [remote access](remote-access.md). It needs [Bun](https://bun.sh).

In the desktop app, open **Settings → About → w-code command** and choose **Install**. If prompted, choose **Add to PATH**, then open a new terminal. **Remove** deletes only the launcher installed by this copy of W Code.

From a checkout, run `bun run build:web` once, then `bun run w-code <command>`. `bun link` in `apps/server` puts `w-code` on your PATH.

| Task                                       | Command                                                       |
| ------------------------------------------ | ------------------------------------------------------------- |
| Start W Code in the background             | `w-code start`                                                |
| Run it in this terminal until Ctrl+C       | `w-code serve`                                                |
| See what runs, and who may reach it        | `w-code status`                                               |
| Open it, and add a folder to its projects  | `w-code open [folder]`                                        |
| Stop it                                    | `w-code stop`                                                 |
| Choose who may reach this computer         | `w-code network off\|tailscale\|lan [--port <number>]`        |
| Come in through a relay                    | `w-code network relay <address>`, `w-code network relay off`  |
| Share the browser and local ports          | `w-code network dev-servers on\|off`                          |
| Run a relay for others to meet at          | `w-code relay [--host <address>] [--port <number>]`           |
| Let one device in                          | `w-code pair`                                                 |
| List devices, and end access               | `w-code devices`, `w-code revoke <id>`, `w-code revoke --all` |
| Let an agent look into a problem           | `w-code triage`                                               |
| Work with threads                          | `w-code thread start\|send\|show\|list\|settle\|configure`    |
| See usage and what your accounts have left | `w-code usage tokens`, `w-code usage limits`                  |
| Start at sign-in and keep running          | `w-code service install`                                      |
| Check, restart or remove the service       | `w-code service status`, `restart`, `uninstall`               |

It uses the profile of the desktop app, `~/.w-code-bun`. `--profile <folder>` or `WCB_PROFILE` picks another one. The log is `host.log` in the profile. It never holds pairing codes or sessions.

One process works on a profile at a time:

- When you open the desktop app while a host runs, its window shows that host. Agents keep running when you close the window. Folder pickers and other native dialogs are missing in that window, so type paths instead.
- When the desktop app is open first, commands talk to it, and a second host waits. It takes over once the app closes.

## Triage

When W Code misbehaves, **Triage an Issue** in Commands opens a thread without a project. Say what went wrong, pick any agent and send. The agent reads W Code's logs, database and source, looks for known issues, and helps with a fix or a GitHub issue. Its playbook tells it to ask before it changes or posts anything. What it may do by itself is up to the thread's permission mode.

When W Code does not start, `w-code triage` does the same in a terminal with Claude Code, Codex or Antigravity, the first of them it finds. `--agent <name>` and `--model <id>` choose others. Each triage keeps its files in a folder of its own in `triage` in the profile. You can delete it afterwards.

## Threads from scripts

`w-code thread` starts, messages and reads threads on the W Code that runs on this computer. They show up in its window like any other thread.

```sh
id=$(w-code thread start . "Find why the tests are slow")
w-code thread send "$id" "Now fix it" --wait
w-code thread show "$id"
w-code thread configure "$id" --provider claude --model claude-opus-5-6
w-code thread settle "$id"
w-code thread list
```

- `start` takes a project's id or a path inside it. The thread gets the project's default settings and permission mode. `--title`, `--provider`, `--model` and `--effort` set others, and `--worktree <branch>` lets it work in a new worktree from that branch. A provider is `codex`, `claude` or the id of another account or agent you added. A wrong one lists them all.
- `-` as the message reads it from stdin.
- `send` goes into a running turn, or starts the next one. When the thread waits with a question, the message answers it. Approvals and secrets are only answered in W Code.
- `--wait` waits until the turn ends and prints the reply. It exits with 1 when the run fails or is stopped, and with 2 when the thread waits for you.
- `show` prints the state and the latest 10 messages, or as many as `--messages` says. `list` shows the project of this folder, or of `--project`.
- `configure` prints who works on a thread. With `--provider`, `--model` or `--effort` it saves that for the next turn. While a turn runs, its provider cannot change.
- `settle` puts a thread away as done, and `unsettle` brings it back. So does a new message. A thread that works cannot be settled.
- `--json` prints all of these as JSON. In `show`, a message has `from` when an agent of another thread or a script sent it.

At most eight turns that scripts and agents started run at once.

## Relay key

`w-code relay` makes its access key the first time and keeps it in `relay.key` in the profile. `WCB_RELAY_KEY` sets another one, of at least 16 characters. `w-code network relay` reads the same variable, or asks for the key. It is no argument because those stay in the shell's history.

## Background service

`w-code service install` starts W Code when you sign in and again if it ends. It runs as you, without administrator rights. Installing opens nothing to the network: use `w-code network` for that. `w-code service uninstall` removes it and leaves your projects and threads alone.

- **Windows**: a scheduled task named `w-code-<computer>-<user>`. It runs while you are signed in, so lock the screen instead of signing out.
- **Linux**: a systemd user unit, `~/.config/systemd/user/w-code.service`. It stops when you sign out unless you run `loginctl enable-linger`.
- **macOS**: a launch agent, `~/Library/LaunchAgents/dev.wcode.bun.service.plist`. Keep the Mac awake to reach it.

On Linux and macOS the service remembers the `PATH` of the terminal you installed it from, which is how it finds `codex` and `claude`. Install it again after you move W Code, Bun or those programs.

## Verify

`bun test apps/server/src/cli packages/remote/src/service.test.ts` runs the command on a temporary profile with a scripted agent, and the service against a fake service manager. It registers nothing. On Windows, `bun apps/desktop/scripts/checks/host.ts` checks the packaged command together with the desktop window, after `WCB_VERIFY_BUILD=1 bun run build`.
