# Architecture

The desktop and browser entry points share a web client and a Bun host. All runtime code is TypeScript. The only required native shell is Electrobun. No Code - OSS checkout or separate Node server is required.

| Component | Responsibility |
| --- | --- |
| apps/desktop | Windows controls, folder selection, trust prompts and window lifetime |
| apps/workbench | React layout, thread navigation, editor buffers, chat, panels and settings |
| packages/protocol | Shared wire types and method signatures, with no browser runtime imports from Bun |
| packages/host | Loopback HTTP, asset containment, SQLite and cancellable job registry |
| packages/workspace | File access, content version checks, search, Git status, diffs, staging and local commits |
| packages/agents | Argument validation, CLI processes, JSONL parsing and cancellation |
| packages/editor | File buffers, text input, syntax, commands, search, undo and group state |
| packages/themes | Theme library, color derivation, and theme file import and export |
| packages/extensions | Bundled contributions and validation of local prompt manifests |
| scripts/web.ts | Local browser entry point without the desktop shell |

## Frontend protocol

A window gets a fresh loopback origin and a bearer capability in the URL fragment. [The example](../examples/frontend/app.js) removes the fragment and keeps the token in session storage. Requests must come from the same origin. The host checks the Host header, the bearer token and the browser origin or same-origin Fetch Metadata when WebView2 omits Origin.

Send JSON arrays of positional arguments to `POST /api/<method>` with an Authorization header containing `Bearer <token>`. [The protocol](../packages/protocol/index.ts) lists all methods. For example, `init` takes `[]`, `list` takes `[""]`, and `read` takes `["src/main.ts"]`. File paths use forward slashes relative to the project. The save version is the content fingerprint returned by read. A null version means create exclusively.

`git` returns the branch and file list plus a checkout snapshot in Git workspaces. Pass a path and `staged` or `unstaged` to `diff` for a scoped patch. Include the original path as the third argument for a staged rename. The one-argument form compares against HEAD. `gitAction` requires the current checkout revision and a stage, unstage or commit request. To stage or unstage a hunk, identify it by ordinal and hash. The host checks the checkout revision, rebuilds the patch for a modified text file and applies the selected hunk only to the index. These writes require a repository root. Commits include the whole index and can run local Git hooks. Use trusted repositories and frontends.

Each thread can run one provider job. `POST /api/run` accepts a Job and streams newline-delimited JSON for text, tool steps, approvals, input, session IDs, usage and completion. The host validates the checkout's canonical path and directory identity before provider dispatch. A fresh thread reports this check as **Preparing workspace**. The host records reasoning activity markers without storing reasoning content.

A page reload calls `POST /api/follow` with `{ "id": "<thread>", "turnId": "<turn>" }` and the same authentication as `run`. The host streams journal entries in sequence order and waits for new entries after reaching the end. This restores pending requests without submitting another job or advancing queued prompts. The original and replayed streams use the same recorded start and finish times. Closing either connection leaves the job running. Explicit stop and host shutdown cancel the process. During shutdown the host queues the interruption for connected clients before closing SQLite and allows up to 1.5 seconds for the HTTP responses to finish. Forks use separate provider sessions.

For `stageLines` and `unstageLines`, pass the hunk identity and a nonempty array of unique zero-based positions among the hunk's added and removed lines in unified order. For multiple hunks in the same file, pass `hunks` in file order with individual identities and line positions. The server verifies all selections, adjusts offsets and applies one partial patch reconstructed from Git. It rejects stale revisions, unsupported file types and selections that cannot preserve a missing final newline.

SQLite stores the journal by workspace scope, thread and turn. Unless a turn is read-only, the host snapshots Git-visible text before invoking the provider and again after exit, including explicit stop. Limits include 3,000 files, a 16 MiB budget and a three-second file scan. Ignored untracked files and common credential paths are skipped. The database may still contain sensitive source text. A restart can compare an interrupted baseline to the newly opened checkout. Concurrent or subsequent edits may appear in that comparison. The review dialog can restore one file or all recorded text changes in that turn, including removal of files created during the turn. It blocks dirty buffers and lists each operation before confirmation. The host rejects active turns and checks every affected path before writing. Before restoring, the host commits a list of planned writes in SQLite. Retrying after a crash skips paths already at the requested version. Only a recorded restore or pending write gives Undo permission to change that path. An independent revert made before Restore stays untouched. A file matching neither recorded version blocks the batch. Each write checks the path again. The journal tracks restores so Undo survives a reload. A failed operation attempts to reverse earlier writes and reports paths that could not be rolled back. Filesystem changes and SQLite cannot commit atomically across a crash. When recreating a POSIX file, new checkpoints retain ordinary permission bits subject to the process umask. They omit special bits and ownership. Older checkpoints use default creation permissions. Recovery excludes permission-only changes, empty directories, Git staging and provider history.

When Restore or Undo replaces an existing file, the host records the temporary file’s random name, file identity, writer process and intended checkpoint side before writing bytes. On reopening that workspace, the host removes a leftover only if the writer has exited, the file identity matches and the bytes still match a prefix of that checkpoint version. It never scans for temporary files by pattern. A crash before registration can leave an empty file. Ordinary saves and newly created files fall outside this recovery step.

Call `previewCheckpoint(thread, turn, path, target)` for the ordered list of paths that need writes. Pass this list as the final argument to `restoreCheckpoint(thread, turn, path, target, expected)` so a change to the write set invalidates the confirmation. Pass `null` for a batch, `"before"` to restore or `"after"` to undo recorded restores. Batch Undo only considers paths marked restored. Hosts still accept the four-argument call from older frontends. This replaces the earlier `restoreFile` request.

The workbench holds the current state in memory and serializes a snapshot per root. Clean files are checked on tab activation and agent completion. Dirty files retain local edits, and stale saves are rejected. Simultaneous editors in separate processes should use separate profiles to avoid competing state writes.

Search matches unsaved files locally. A replacement preview captures the exact text of affected dirty buffers. The workbench checks those snapshots and all affected disk versions before starting writes. In a mixed batch it saves clean files first, then applies the buffer changes together with one undo entry per file, including recovered files without a mounted editor. Dirty buffers stay in memory until the user saves them. If a mixed batch fails, the workbench attempts to reverse earlier disk writes in reverse order, skipping files with newer edits. Disk-only batches can leave partial results after a late failure.

## Boundaries for future work

A remote web service would need authenticated users, workspace authorization, durable background jobs, event replay and conflict handling for concurrent clients. The local token is for one trusted browser or webview. Keep the host bound to loopback. A remote extension registry would also need distribution, signing and update policies. Local command manifests currently accept data only.

## Editor

The editor uses an accessible textarea over a syntax layer. It keeps UTF-16 offsets against LF text and preserves original line endings on undo. Each path has one shared text buffer. Each thread and group has its own view. The optional group state restores the layout from the workspace snapshot. The legacy tabs array remains the union of open files and active remains the focused path.

The host can call `revealLine(line, column = 1, length = 0)` with one-based coordinates. The length selects a match in UTF-16 units. The find, replace and go-to-line commands target the active editor. Syntax highlighting uses local lexical rules. A [lazy TypeScript worker](../packages/editor/language/README.md) provides diagnostics, quick info and completions for open TS and JS buffers. It cannot see unopened dependencies or project configuration. Files above 400,000 UTF-16 units use plain text, and word wrap lays out all rows.

After `bun run build:web`, run `bun scripts/editor-groups.ts` to test an isolated Orbit session with multiple groups, pinning, thread switching and reload. Set `WCB_EDITOR_SHOTS` to an output directory to capture the workbench, split view and tab actions.
