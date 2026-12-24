# Sharing project actions in `w.json`

Put a `w.json` in the project's folder and commit it to share actions with everyone who opens the project in W Code. They appear after your own actions in the chat's actions menu and in Commands.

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
| `ignoreRepositories` | Folders, relative to the project, that W Code does not search for repositories. |

The names match T3 Code's `t3.json`. Only the file in the project's own folder counts, never one in a worktree. Your own action replaces a shared one with the same name. A file with a mistake shares nothing, and **Settings → Projects** says what is wrong with it.

## Allowing commands

The file comes with the repository, so its commands are not trusted. W Code shows each command in full and asks before it runs for the first time. It asks again when the command, its triggers or its preview address change. The actions that run by themselves are asked about when a worktree is created. A settle action that is not allowed does not run and says so. **Settings → Projects → Shared in w.json** shows what is allowed and takes it back.

The host keeps the answers in this profile, by project, name and exact contents. It reads the file again when you allow something and refuses if it is no longer what you saw. It also refuses links, files over 64 KB and text with invisible characters. What an allowed command starts, such as a script in `package.json`, is not checked and can change without a question.

Run `bun test packages/host/projects/projectConfig.test.ts`, then `bun run build:web` and `bun scripts/checks/projects/shared-config.ts` with an optional screenshot directory.
