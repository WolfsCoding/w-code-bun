# Managed policy

An administrator can set defaults, lock settings and limit what agents may do for every user of a computer. Without a policy nothing here applies.

## Write a policy

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "supportUrl": "https://it.example.com/w-code",
  "settings": {
    "language": { "value": "en", "locked": false },
    "claudeModel": { "value": "opus", "locked": true }
  },
  "limits": {
    "maxAccess": "auto-accept-edits",
    "providers": ["claude"],
    "connect": false,
    "updates": false
  }
}
```

`schemaVersion` and `organization` are required. Every user of the computer can read the policy, so keep secrets out of it.

## Where it goes

| System                          | Place                                                                                          |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| Windows, Group Policy or Intune | The string value (`REG_SZ`) `Policy` under `HKLM\SOFTWARE\Policies\WCodeBun`, holding the JSON |
| Windows, file                   | `C:\Program Files\WCodeBun\policy.json`                                                        |
| macOS                           | `/Library/Application Support/WCodeBun/policy.json`                                            |
| Linux                           | `/etc/w-code-bun/policy.json`                                                                  |

Use one place. Make sure that only administrators can write to it. The app reads the policy once when it starts, so restart it after a change. When the policy is gone, users get their own saved settings back.

W Code does not start when there are two policies, or when one cannot be read, is not valid or has a name this version does not know. It then says what is wrong. Update the app before you use a name from a newer version.

## Settings

The names and values are those of `defaults` in [packages/preferences](../packages/preferences/index.ts). `"locked": false` only replaces the default. `"locked": true` also wins over what users and their projects chose, and Settings shows who manages it. Saved themes (`customThemes`) and shortcuts (`bindings`) belong to the user and cannot be managed. `lightTheme` and `darkTheme` take a built-in theme.

## Limits

- `maxAccess` is the broadest permission mode a turn can run with: `approval-required`, `auto-accept-edits`, `auto` or `full-access`. A thread or scheduled task above it does not run until someone lowers it.
- `providers` lists the agents that run: `codex`, `claude`, `antigravity`, `kiro`, `fx`, `opencode`, `grok` and `acp`, which stands for every agent a user adds by its program. It holds for all accounts of an agent. It also turns off text generators, the model APIs a user can add for titles and commit messages.
- `connect: false` turns W Connect off, and [agents outside the app](remote-access.md#let-agents-in-a-terminal-use-w-code) with it.
- `updates: false` stops the app from looking for updates, for computers that get them another way.

The host checks the limits before a turn starts, so they also hold for custom frontends.

## Try one out

A development build and `bun run web` take a policy file from `WCB_DEV_POLICY` in place of the installed one. A released build ignores it.

## What it does not cover

- **The agents' own CLIs.** A user can run `codex` or `claude` in a terminal, also in the one inside W Code. Restrict them with their vendors' managed settings.
- **The app itself.** It is installed in the user's own folder and can be changed or replaced there. Use the system's application control if that matters.
- **Administrators.** They can change the policy.
- **MCP servers.** A policy cannot list or forbid them.
- **Remote access.** `connect` only covers W Connect and agents outside the app. A user can still pair their own devices with the app.
