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
| packages/editor | File buffers, text input, syntax, commands, search, undo and view state |
| packages/extensions | Bundled contributions and validation of local prompt manifests |
| scripts/web.ts | Local browser entry point without the desktop shell |

## Frontend protocol

A window gets a fresh loopback origin and a bearer capability in the URL fragment. [The example](../examples/frontend/app.js) removes the fragment and keeps the token in session storage. Requests must come from the same origin. The host checks the Host header, the bearer token and the browser origin or same-origin Fetch Metadata when WebView2 omits Origin.

Send JSON arrays of positional arguments to `POST /api/<method>` with an Authorization header containing `Bearer <token>`. [The protocol](../packages/protocol/index.ts) lists all methods. For example, `init` takes `[]`, `list` takes `[""]`, and `read` takes `["src/main.ts"]`. File paths use forward slashes relative to the project. The save version is the content fingerprint returned by read. A null version means create exclusively.

`git` returns the branch and file list plus a checkout snapshot in Git workspaces. Pass a path and `staged` or `unstaged` to `diff` for a scoped patch. Include the original path as the third argument for a staged rename. The one-argument form compares against HEAD. `gitAction` requires the current checkout revision and a stage, unstage or commit request. These writes require a repository root. Commits include the whole index and can run local Git hooks. Use trusted repositories and frontends.

`POST /api/run` accepts a single Job object. Its newline-delimited JSON response carries session IDs, progress, text and a terminal end or error event. A thread can own one live job at a time. An explicit cancel, stream disconnect or desktop window close aborts the associated process. Browser connections must remain open for live runs. Forks use separate provider sessions.

The workbench holds the current state in memory and serializes a snapshot per root. Clean files are checked on tab activation and agent completion. Dirty files retain local edits, and stale saves are rejected. Simultaneous editors in separate processes should use separate profiles to avoid competing state writes.

## Boundaries for future work

A remote web service would need authenticated users, workspace authorization, durable background jobs, event replay and conflict handling for concurrent clients. The local token is for one trusted browser or webview. Keep the host bound to loopback. A remote extension registry would also need distribution, signing and update policies. Local command manifests currently accept data only.
