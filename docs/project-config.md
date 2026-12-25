# Sharing project settings in `w.json`

Put a `w.json` in the project's folder and commit it to share actions and defaults with everyone who opens the project in W Code. The actions appear after your own actions in the chat's actions menu and in Commands.

```json
{
  "scripts": [
    {
      "name": "Set up",
      "command": "bun install",
      "icon": "configure",
      "runOnWorktreeCreate": true,
      "async": false
    },
    {
      "name": "Dev",
      "command": "bun dev",
      "stopOnSettle": true,
      "previewUrl": "http://localhost:3000",
      "autoOpenPreview": true
    }
  ],
  "iconPath": "assets/logo.svg",
  "defaultThreadEnvMode": "worktree",
  "worktreeSubmodules": "top-level",
  "worktreeSparsePatternsPath": ".github/sparse-checkout",
  "ignoreRepositories": ["vendor/big"]
}
```

| Field | Meaning |
| --- | --- |
| `name`, `command` | Required, on one line. Names are unique and up to 50 characters. |
| `icon` | `play` (default), `test`, `lint`, `configure`, `build` or `debug`. |
| `runOnWorktreeCreate` | Runs in each new worktree. |
| `async` | With `runOnWorktreeCreate`, `false` holds messages until the command succeeds. |
| `runOnSettle` | Runs in a worktree once the last thread in it settles. |
| `stopOnSettle` | Ends the action's terminals when their thread settles. |
| `previewUrl`, `autoOpenPreview` | An HTTPS address or a server on this computer, and whether it opens once the server answers. |
| `iconPath` | An image in the project, shown before a favicon W Code finds. |
| `defaultThreadEnvMode` | Where new threads start: `local` for the current checkout, or `worktree` for a new one. |
| `worktreeSubmodules` | What new worktrees do with submodules: `none`, `top-level` or `recursive`. |
| `worktreeSparsePatternsPath` | A file with sparse checkout patterns, in the syntax of `.gitignore`. New worktrees hold only the files it names. Needs Git 2.35. |
| `ignoreRepositories` | Folders, relative to the project, that W Code does not search for repositories. |

The names match T3 Code's `t3.json`. Only the file in the project's own folder counts, never one in a worktree. Your own action replaces a shared one with the same name, and **Import scripts** on the project's page in **Settings → Projects** makes a shared action your own. A file with a mistake shares nothing, and the same page says what is wrong with it.

What you set yourself goes first: the project's override in Settings, then your setting for all projects, then `w.json`, then W Code's default. An icon you picked replaces `iconPath`. **Settings → Threads** and **Worktrees** say when a value comes from `w.json`, and **Reset** goes back to it.

The patterns are read from the project's folder, also when a worktree starts from an older branch. When the file is missing, no worktree is made and W Code says why. A worktree moved from another machine is always complete. T3 Code's `worktreeLayout` is not supported.

## Allowing commands

The file comes with the repository, so its commands are not trusted. W Code shows each command in full and asks before it runs for the first time. It asks again when the command, its triggers or its preview address change. The actions that run by themselves are asked about when a worktree is created. A settle action that is not allowed does not run and says so. **Shared in w.json** on the project's page in **Settings → Projects** lists the commands, and **Approve** and **Revoke** there change your answer.

The host keeps the answers in this profile, by project, name and exact contents. It reads the file again when you allow something and refuses if it is no longer what you saw. It also refuses links, files over 64 KB and text with invisible characters. What an allowed command starts, such as a script in `package.json`, is not checked and can change without a question.

Run `bun test packages/host/src/projects/projectConfig.test.ts`, then `bun run build:web` and `bun apps/workbench/scripts/checks/projects/shared-config.ts` or `shared-defaults.ts` with an optional screenshot directory.
