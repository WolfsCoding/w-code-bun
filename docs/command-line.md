# Command line and background service

`w-code` runs W Code without its window and manages [remote access](remote-access.md). It needs [Bun](https://bun.sh).

From a checkout, run `bun run build:web` once, then `bun run w-code <command>`. `bun link` in the checkout puts `w-code` on your PATH.

| Task                                      | Command                                                       |
| ----------------------------------------- | ------------------------------------------------------------- |
| Start W Code in the background            | `w-code start`                                                |
| Run it in this terminal until Ctrl+C      | `w-code serve`                                                |
| See what runs, and who may reach it       | `w-code status`                                               |
| Open it, and add a folder to its projects | `w-code open [folder]`                                        |
| Stop it                                   | `w-code stop`                                                 |
| Choose who may reach this computer        | `w-code network off\|tailscale\|lan [--port <number>]`        |
| Come in through a relay                   | `w-code network relay <address>`, `w-code network relay off`  |
| Share the browser and local ports         | `w-code network dev-servers on\|off`                          |
| Run a relay for others to meet at         | `w-code relay [--host <address>] [--port <number>]`           |
| Let one device in                         | `w-code pair`                                                 |
| List devices, and end access              | `w-code devices`, `w-code revoke <id>`, `w-code revoke --all` |
| Start at sign-in and keep running         | `w-code service install`                                      |
| Check, restart or remove the service      | `w-code service status`, `restart`, `uninstall`               |

It uses the profile of the desktop app, `~/.w-code-bun`. `--profile <folder>` or `WCB_PROFILE` picks another one. The log is `host.log` in the profile. It never holds pairing codes or sessions.

One process works on a profile at a time:

- When you open the desktop app while a host runs, its window shows that host. Agents keep running when you close the window. Folder pickers and other native dialogs are missing in that window, so type paths instead.
- When the desktop app is open first, commands talk to it, and a second host waits. It takes over once the app closes.

`w-code relay` makes its access key the first time and keeps it in `relay.key` in the profile. `WCB_RELAY_KEY` sets another one, of at least 16 characters. `w-code network relay` reads the same variable, or asks for the key. It is no argument because those stay in the shell's history.

## Background service

`w-code service install` starts W Code when you sign in and again if it ends. It runs as you, without administrator rights. Installing opens nothing to the network: use `w-code network` for that. `w-code service uninstall` removes it and leaves your projects and threads alone.

- **Windows**: a scheduled task named `w-code-<computer>-<user>`. It runs while you are signed in, so lock the screen instead of signing out.
- **Linux**: a systemd user unit, `~/.config/systemd/user/w-code.service`. It stops when you sign out unless you run `loginctl enable-linger`.
- **macOS**: a launch agent, `~/Library/LaunchAgents/dev.wcode.bun.service.plist`. Keep the Mac awake to reach it.

On Linux and macOS the service remembers the `PATH` of the terminal you installed it from, which is how it finds `codex` and `claude`. Install it again after you move W Code, Bun or those programs.

## Verify

`bun test apps/cli packages/remote/service.test.ts` runs the command on a temporary profile, and the service against a fake service manager. It registers nothing. On Windows, `bun scripts/checks/app/host.ts` checks the packaged command together with the desktop window, after `WCB_VERIFY_BUILD=1 bun run build`.
