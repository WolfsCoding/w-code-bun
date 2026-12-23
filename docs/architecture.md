# Architecture

The desktop and browser entry points share a web client and a Bun host. All runtime code is TypeScript. The only required native shell is Electrobun. No Code - OSS checkout or separate Node server is required.

| Component | Responsibility |
| --- | --- |
| apps/desktop | Windows controls, folder selection, trust prompts and window lifetime |
| apps/workbench | React layout, thread navigation, per-thread workspaces, editor buffers, chat, panels and settings |
| apps/mobile | The phone app, with its own packages and lockfile |
| packages/protocol | Shared wire types and method signatures, with no browser runtime imports from Bun |
| packages/host | Loopback HTTP, asset containment, SQLite, the project list, one checkout per workspace root and the cancellable job registry |
| packages/remote | Paired devices, the gateway, the command line, the service, other machines, guests and the relay |
| packages/workspace | File access, content version checks, search, Git status, diffs, staging, commits and pushes |
| packages/agents | Argument validation, CLI processes, JSONL parsing and cancellation |
| packages/mcp | The MCP server model and its validation, shared by the page and the host |
| packages/editor | File buffers, text input, syntax, commands, search, undo and group state |
| packages/themes | Theme library, color derivation, and theme file import and export |
| packages/extensions | Bundled contributions and validation of local prompt manifests |
| scripts/web.ts | Local browser entry point without the desktop shell |

## Projects, threads and workspaces

One built-in window and one host serve every project. A project is `{ id, root, name }`, and its id is the canonical path of its folder. Every thread names its `project`, and optionally a `worktree`, the root of a Git worktree of that project. The thread's workspace root is `worktree ?? project.root`. The workbench can have no thread selected (`State.current` is `null`), and then no workspace panel is mounted for the selection. The chat then holds a thread that is not in the state yet. Its first change adds and selects it.

Threads started without a project belong to a project of their own, the `scratch` folder beside the database. `init` names it as `scratch` and `openScratch()` creates it. The workbench leaves it off its project lists until it has threads, and does not remove or archive it. Custom frontends have none.

The host opens one checkout per workspace root. A checkout owns its files, turn journal, search request and Git locks, so two projects never wait on each other: a search in one does not cancel a search in the other, and a restore or rewind is refused only while a turn runs in the same checkout. A root is accepted when it is a listed project or a Git worktree of one, which the host asks Git to confirm.

`projects`, `addProject(path?, create?)` and `removeProject(id)` manage the list. Without a path the host shows its native folder dialog. A custom frontend always gets that dialog where there is one, whatever path it sends, and it cannot call `browseFolders`, `newProject`, `cloneProject` or `publishProject`: the user picks every folder that code can reach. `addProject` returns the project with its saved threads, preference overrides, unsaved recovery text and running turns. Removing a project ends its terminals and searches and takes it off the list. It is refused while one of the project's threads is running. A folder that a thread of another project still works in, such as a worktree that is also a project, keeps its terminals and unsaved text. The project's saved row stays, so adding the folder again brings its threads back. `persist(state, projects)` names the projects whose threads the state holds, so a project that is not loaded keeps its own. The workbench sends each changed project in a request of its own, so the request size limit applies to one project and not to all of them together.

The SQLite `projects` table keeps one row per project in the shape older builds wrote: that project's threads and recovery text. `projectList` holds the ordered list per frontend, and `workbench` holds the state all projects share, such as the selected thread and the sidebar, and every project's todos by project id. The first start on an older database lists every saved row as a project, stamps its threads with the project and copies the shared state from the most recently used row. Rows are never rewritten in a shape an older build cannot read. A custom frontend in a separate window is named by its build folder and has its own list, state and preferences. One that replaces the workbench is served by the same host and shares all of it.

Preferences are device values plus overrides per project. `preferences(scope, patch, project?)` writes them and returns `{ device, projects }`. The workbench resolves them for the project of the selected thread, and a new thread starts with the defaults of its own project, including its permission mode.

The workbench keeps what belongs to a thread keyed by thread: its panel, search request and results, open diff, editor groups and terminals. Buffers, undo history, the language service and Git status are keyed by workspace root, so threads in the same folder share a file's text and threads in different folders never do. Panels of threads you have visited stay mounted while hidden, which is how a search or an expanded tree is still there when you return.

## Frontend protocol

A window gets a fresh loopback origin and a bearer capability in the URL fragment. [The example](../examples/frontend/app.js) removes the fragment and keeps the token in session storage. Requests must come from the same origin. The host checks the Host header, the bearer token and the browser origin or same-origin Fetch Metadata when WebView2 omits Origin.

Send JSON arrays of positional arguments to `POST /api/<method>` with an Authorization header containing `Bearer <token>`. [The protocol](../packages/protocol/index.ts) lists all methods. Calls that act in a workspace take its root as the first argument. For example, `init` takes `[]`, `list` takes `[root, ""]`, and `read` takes `[root, "src/main.ts"]`. `init` returns the project list, the shared state and, once, the project named when the app was started. File paths use forward slashes relative to the workspace root. The save version is the content fingerprint returned by read. A null version means create exclusively.

`git` returns the branch and file list plus a checkout snapshot in Git workspaces. Pass a path and `staged` or `unstaged` to `diff` for a scoped patch. Include the original path as the third argument for a staged rename. The one-argument form compares against HEAD. `gitAction` requires the current checkout revision and a stage, unstage or commit request. To stage or unstage a hunk, identify it by ordinal and hash. The host checks the checkout revision, rebuilds the patch for a modified text file and applies the selected hunk only to the index. These writes require a repository root. Commits include the whole index and can run local Git hooks. Use trusted repositories and frontends.

`branches` lists local branches, remote branches and tags, the latest commit first, and takes the recent ones from the reflog of HEAD. `branchAction` checks out, creates, merges, updates, renames or deletes. It accepts only refs that `branches` lists, apart from a typed revision, and returns the files it removed so that their tabs close. A merge with conflicts is aborted, and an unmerged branch is deleted only with `force`. All of it is refused while a job runs in the same workspace.

`push(head)` sends the checked out branch to the same name on `origin` and tracks it. It is refused when `head` is no longer the current commit, and it never forces. `pullDraft(base?)` suggests a title and description from the commits the branch adds to a base. `createPull` pushes the branch, creating it first when a new name is given, and opens the pull request through the GitHub CLI.

Each thread can run one provider job, and threads in different projects run at the same time. `POST /api/run` accepts a Job, which names its `workspace`, and streams newline-delimited JSON for text, tool steps, approvals, input, session IDs, usage and completion. The host validates the checkout's canonical path and directory identity before provider dispatch. A fresh thread reports this check as **Preparing workspace**. The host records reasoning activity markers without storing reasoning content.

A page reload calls `POST /api/follow` with `{ "workspace": "<root>", "id": "<thread>", "turnId": "<turn>" }` and the same authentication as `run`. The host streams journal entries in sequence order and waits for new entries after reaching the end. This restores pending requests without submitting another job or advancing queued prompts. The original and replayed streams use the same recorded start and finish times. Closing either connection leaves the job running. Explicit stop and host shutdown cancel the process. During shutdown the host queues the interruption for connected clients before closing SQLite and allows up to 1.5 seconds for the HTTP responses to finish. Forks use separate provider sessions.

MCP servers come only from Settings, never from a project folder. The host keeps them in the `mcpServers` table and their secret values in the credential store, and the page only learns that a value is set. A turn that can write gets the enabled servers of its project. Read-only turns and generated text get none. Codex receives them as config overrides, with secrets in its environment and hidden from the agent's shell. Claude Code receives a file in a temporary folder only the user can open, deleted once its servers have started, when the turn is stopped and when the app closes. The folder is named after the app's process, and a start deletes the folders of processes that ended without doing so. Approval requests and questions are shown without the secrets. `codex exec` cannot ask for approval, so Codex refuses MCP tools in Supervised and Auto-accept edits. `scripts/mcp-cli.ts` checks this against the installed CLIs without contacting a provider.

For `stageLines` and `unstageLines`, pass the hunk identity and a nonempty array of unique zero-based positions among the hunk's added and removed lines in unified order. For multiple hunks in the same file, pass `hunks` in file order with individual identities and line positions. The server verifies all selections, adjusts offsets and applies one partial patch reconstructed from Git. It rejects stale revisions, unsupported file types and selections that cannot preserve a missing final newline.

SQLite stores the journal by workspace scope, thread and turn. Unless a turn is read-only, the host snapshots Git-visible text before invoking the provider and again after exit, including explicit stop. Limits include 3,000 files, a 16 MiB budget and a three-second file scan. Ignored untracked files and common credential paths are skipped. The database may still contain sensitive source text. A restart can compare an interrupted baseline to the newly opened checkout. Concurrent or subsequent edits may appear in that comparison. The review dialog can restore one file or all recorded text changes in that turn, including removal of files created during the turn. It blocks dirty buffers and lists each operation before confirmation. The host rejects active turns and checks every affected path before writing. Before restoring, the host commits a list of planned writes in SQLite. Retrying after a crash skips paths already at the requested version. Only a recorded restore or pending write gives Undo permission to change that path. An independent revert made before Restore stays untouched. A file matching neither recorded version blocks the batch. Each write checks the path again. The journal tracks restores so Undo survives a reload. A failed operation attempts to reverse earlier writes and reports paths that could not be rolled back. Filesystem changes and SQLite cannot commit atomically across a crash. When recreating a POSIX file, new checkpoints retain ordinary permission bits subject to the process umask. They omit special bits and ownership. Older checkpoints use default creation permissions. Recovery excludes permission-only changes, empty directories, Git staging and provider history.

When Restore or Undo replaces an existing file, the host records the temporary file’s random name, file identity, writer process and intended checkpoint side before writing bytes. On reopening that workspace, the host removes a leftover only if the writer has exited, the file identity matches and the bytes still match a prefix of that checkpoint version. It never scans for temporary files by pattern. A crash before registration can leave an empty file. Ordinary saves and newly created files fall outside this recovery step.

Call `previewCheckpoint(thread, turn, path, target)` for the ordered list of paths that need writes. Pass this list as the final argument to `restoreCheckpoint(thread, turn, path, target, expected)` so a change to the write set invalidates the confirmation. Pass `null` for a batch, `"before"` to restore or `"after"` to undo recorded restores. Batch Undo only considers paths marked restored. Hosts still accept the four-argument call from older frontends. This replaces the earlier `restoreFile` request.

The workbench holds the current state in memory and saves one snapshot, which the host splits into a row per project and the shared row. Clean files are checked on tab activation and agent completion. Dirty files retain local edits, and stale saves are rejected. Simultaneous editors in separate processes should use separate profiles to avoid competing state writes.

Search matches unsaved files locally. A replacement preview captures the exact text of affected dirty buffers. The workbench checks those snapshots and all affected disk versions before starting writes. In a mixed batch it saves clean files first, then applies the buffer changes together with one undo entry per file, including recovered files without a mounted editor. Dirty buffers stay in memory until the user saves them. If a mixed batch fails, the workbench attempts to reverse earlier disk writes in reverse order, skipping files with newer edits. Disk-only batches can leave partial results after a late failure.

The Usage dialog counts tokens the providers reported, one `turnUsage` row per turn with its thread, provider, model and time. Rows stay when a turn is rewound or its thread is deleted, and the first start on an older profile fills the table from the turn journal. A resumed Codex session reports its running total, so `codexSessions` keeps the last total of each session and a turn gets the difference. `usage()` returns the rows of every project, and `archivedThreads()` the threads of archived projects, which the workbench does not hold. The dialog adds usage that exists only on saved messages, which has no date when the message has none and then counts in All time only. Costs are an estimate: `modelPrices()` takes list prices from LiteLLM's public table, which the host downloads at most once a day without naming a model, and the dialog multiplies them with each turn's tokens. Higher rates for long contexts are not applied, and a model without a price is shown as unpriced.

`usageLimits()` asks the installed CLIs for the account's windows, `codex app-server` with `account/rateLimits/read` and Claude Code with a `get_usage` control request. Neither sends a prompt, and a CLI that does not answer gets a message in place of numbers. Next to the account's own windows, a window of a single model is listed with the model's name when the CLI gives one: Claude's `model_scoped` entries and `weekly_scoped` limits, and the entries of Codex's `rateLimitsByLimitId` that carry a `limitName`. Any other shape is left out. Only labels, percentages, window lengths, reset times and the number of banked resets with their next expiry leave the reader. `redeemReset(provider, option)` spends one banked reset after a confirmation in the dialog. A try without an answer keeps its idempotency key for the next one, so it cannot spend two. Codex takes it through `account/rateLimitResetCredit/consume`. Claude Code offers resets only on its interactive `/usage` screen, and Anthropic's API only to that client. So `packages/agents/claudeResets.ts` reads the CLI's access token and organization from its config folder and makes the same requests under the CLI's user agent, as T3 Code does. These endpoints are undocumented and rate limited. On a 429 the resets last read stay listed, and when none were read the dialog says so. On macOS the token is in the keychain, which is not read, so there are none. The host keeps an answer for a minute, so the workbench can ask at its start, every five minutes while its window is visible, and when the dialog opens, and only the dialog's Refresh starts the CLIs again within that minute. The ring at the bottom of the thread rail shows the highest used share among those windows and stays empty while none is known.

## Remote access

The host the desktop app starts listens on loopback, with a token only its own window gets. Remote access adds a second listener, the gateway. It is off until the user turns it on or connects over SSH, WSL or a relay, and it never accepts the window's token. Whoever holds a device session can run commands as the user, because a device has the terminal and the agents. The rules below exist to decide who gets one.

### Who can connect

| Who | How it signs in | What it may do |
| --- | --- | --- |
| The app's own window | A token made at start, in the URL fragment. Loopback listener only | Everything |
| The `w-code` command | A token in `host.json` in the profile, readable by the user only, gone when the host stops. Loopback listener only, and never from a web page | Status, codes, devices, network, opening a project, stopping the host. `window` returns the window's address, so this token is worth as much as the window's |
| A paired device: a browser, the mobile app, or W Code on another machine | A device session from a one-time code | Everything the workbench does, terminals included. It cannot create codes, list or revoke other devices, change network access, share threads, or use this computer's connections to other machines. Methods in `localOnly` in `packages/remote/policy.ts` are refused, and native dialogs never open for it |
| A guest | A guest session from a link for one thread | Read that thread. With **Allow messages**, propose a message, which runs only when the owner sends it. A guest session is not a device session: it is checked by other code, and no `/api/` route accepts it |

A new protocol method is open to devices unless it is added to `localOnly`. That is safe because a device already has a shell. It is never open to guests, whose routes are written out by hand.

### Pairing and removal

A code has 12 characters from an alphabet without look-alikes (60 bits), lasts five minutes and works once. The host keeps codes in memory as hashes, so a restart ends them. Creating one needs the window or the `w-code` command. The link form is `http://<address>:<port>/pair#<code>`, and a fragment is not sent to servers or logs.

The device posts the code with a name and gets a session: 32 random bytes, of which the host stores only the SHA-256 hash. A session ends when it is revoked, when the device signs out, or after 30 days without use. Revoking it closes its open streams, sockets and terminals at once. A turn the device started keeps running, as it does when a window closes.

Wrong codes are counted per address (10 a minute) and in total (60 a minute). Beyond that every try is refused, right or wrong.

### What the gateway checks

In this order, before a request body is read:

1. The address the connection comes from. **Tailscale only** listens on the tailnet address and loopback. **Local network** listens on every interface and drops peers that are not on a private, link-local or tailnet address, so a machine with a public address is not open to the internet.
2. The Host header. Any IPv4 literal, `localhost`, this computer's name and its tailnet name pass. Every other name is refused, which stops DNS rebinding: a rebound page still sends its own name.
3. The browser's origin. A request with an Origin header must come from the page the gateway served. Native apps send none, or on Android the address of the gateway itself. `Sec-Fetch-Site` must not name another site.
4. The session. It travels in the Authorization header, or for a WebSocket as a subprotocol, never in a URL sent to a server and never in a cookie. A cookie would also be sent to every other port on this computer, and agents start web servers there.

Only the static files, the public descriptor, `POST /pair` and `POST /guest/join` answer without a session. The descriptor holds the computer's name, a random id and the relay key, so an app can tell that it reached the machine it paired with before it sends a session.

Plain HTTP on a local network is not encrypted. Someone who can record traffic there can read it and take the session. The app says so next to the switch. Tailscale and the relay encrypt, and SSH and WSL do not leave the tunnel or the computer.

### Several clients on one host

A page sends its whole state when it saves. The host keeps what each page last had, and merges a save field by field against it: a field the page did not change keeps the value another page saved. Conversations merge by turn. A page is told over a WebSocket that something changed, and `sync` returns it. What belongs to one screen stays there: the selected thread, open tabs, panel widths and drafts. A page the host no longer remembers is refused when it saves, and loads again. A turn started on one page is followed by the others through the journal. A queued message uses its own id as the turn's, so when two pages start it, the second joins the first.

A page can also save only the threads it changed. It marks the save as `partial`, and the threads it leaves out stay as they are. Without the mark they count as deleted.

An answer to `sync` counts as delivered when the host sends it. A client that did not get it has to load again before it saves, or its old copy would count as its own change and undo someone else's. For the same reason it must not save while a `sync` is under way. The phone app keeps to both.

### The phone app

`apps/mobile` is a paired device like any other, with its own packages and lockfile. `src/core` holds everything but the screens and runs without a phone. It shares `packages/protocol` and the workbench's thread logic, so both save the same messages.

- It asks the descriptor for the computer's id before it sends a code or a session, on every connection, and follows no redirect. Behind a relay the key in the pairing link proves the computer.
- The session is in the phone's secure storage, bound to the device and readable only while it is unlocked. Once the computer refuses it, the app clears the screen and deletes it.
- Plain HTTP is limited to private and tailnet addresses in `src/core/link.ts`, because Android can only allow it for all addresses or for named ones. iOS allows it for the local network.

### Phone alerts

A paired phone hands the host its push address with `phoneAlerts`, and only for itself. The host sends alerts when a turn ends or an agent asks for something, unless the user stopped the turn. Nothing is sent until the user turns on **Phone alerts** on the computer, which no device can do.

An alert holds a fixed sentence, the host's random id and the thread's id. **With names** adds the thread title and the project name. Prompts, replies, file names, sessions and codes never go in. It has no actions: an approval needs the open app and its session. `remoteAlerts` keeps the push addresses. A database trigger deletes one together with its device, so every way a session ends also ends its alerts. Sending is behind `PushSender` in `packages/remote/alerts.ts`, and tests replace it.

### The host without a window

`w-code serve` runs the host by itself on the same profile as the app. One process holds a profile at a time. When the app finds the host running it opens its window on it, and when the background service finds the app running it waits and takes over once the app closes. The service is a scheduled task on Windows, a systemd user unit on Linux and a launch agent on macOS. Only `w-code service install` creates it.

### Other machines

W Code reaches another machine as a paired device of its host. Each kind of connection ends in an address of that host's gateway: the machine's own address, a port that `ssh -L` forwards, the localhost port WSL shares with Windows, or a loopback port in front of the relay. The session is kept in the system's credential store. The machine opens in a window of its own, which shows the workbench its host serves on its own origin. That page cannot reach this computer's host.

For SSH and WSL, W Code copies its own host to `~/.w-code-bun/runtime/<version>` on the other side, starts it and has it make a code. Sign-in to SSH is left to the user's `ssh`: W Code passes no keys and no passwords, runs in batch mode, and an unknown host key is refused. The other side needs Bun.

### Moving a thread

The machine that has the thread sends it over that connection. The conversation goes along without provider sessions, drafts or queued messages. In a Git checkout, commits the other side lacks, staged and unstaged changes and new files travel as a Git pack: a commit of the files as they are, on one of the index, on `HEAD`. Making it changes nothing in the checkout. Ignored files and changes to files that usually hold secrets stay behind. The other machine picks its project by comparing commits, puts the work in a new worktree on a new branch, and never changes a branch or checkout it had. The thread's new id comes from its content, so a move that is repeated after a lost answer finds the thread that is there. The thread here becomes read-only only after the other side has confirmed. Repository hooks are off on both sides, and Git checks every object of the pack before any file is written.

### Guests

A link carries 32 random bytes in its fragment. The first browser swaps them for a session of its own, and the host keeps a hash of whichever is current. `POST /guest/join`, `/guest/thread` and `/guest/message` are all there is, in `packages/remote/guests.ts`. The page asks for the thread every second and a half, so a link that ended shows nothing from the next request on.

What a guest gets is built field by field in `view`, so a new field on a thread or message stays private until someone adds it there. Tools are only counted, and an error is only named as one, because both can hold paths, accounts and secrets. A proposed message is stored with the link, not in the thread. Characters that hide text are removed from it, since the owner decides by what they see.

### What crosses a relay

A relay lets two machines meet when neither can reach the other. The host keeps a connection to it, and the app asks it for one. `w-code relay` runs one. W Code does not come with a public relay, and the W Connect account is not involved.

The two ends set up their own encryption through it: X25519 with a fresh key on each side plus the host's fixed key, HKDF-SHA256 and AES-256-GCM, with a counter as nonce and an authenticated end of stream. The host's key is in the pairing link, `<relay>/pair#<code>.<host key>`, so the relay cannot pose as the host. Inside is the same gateway with the same checks.

| The relay sees | The relay does not see |
| --- | --- |
| The addresses of both ends, the host's key, when they connect and how much they send | Codes, sessions, threads, files, commands |

It can refuse, delay or cut connections. It cannot read, change or replay them, and a connection it cuts is reset, so it does not pass for a finished one. A host proves that it owns its key, so nobody can take its place, and it needs the relay's access key to register. Neither is sent: both answer a challenge. Whoever knows a host's key can open a connection to it, and then needs a code or a session like everyone else. A browser cannot use a relay: the page would have to come from the relay, which could then change it.

A client opens one WebSocket to `<relay>/connect/<host key>` for each TCP connection it would make to the gateway, and waits for the text `open`. From then on every message is binary:

1. The client sends `0x01` and its one-time public key (32 bytes).
2. The host sends its own one-time public key (32 bytes) and a sealed frame of type 0.
3. Both send sealed frames: type 1 holds up to 32 KB of the connection's bytes, type 2 a 32-bit big-endian count of bytes the sender may send again, and type 3 ends that direction.

The keys are 64 bytes of HKDF-SHA256, the first half for client to host and the second for host to client. The input is X25519(client one-time, host key) followed by X25519(client one-time, host one-time). The salt is SHA-256 of `w-code relay 1` and the raw host key, client one-time key and host one-time key. The info is `frames`. A sealed frame is AES-256-GCM over the type byte and content, with the 16-byte tag at the end. Its nonce is the number of frames that direction has sent before, as 12 bytes big-endian. A side may have 512 KB on the way before it waits for a type 2 frame. Anything unexpected ends the connection.

### Limits

- A process that runs as the user can read `host.json`, the database and the credential store. Remote access does not defend against it, and nothing else in W Code does.
- Revoking a device does not undo what it did. A device with a shell can leave other ways in.

## Boundaries for future work

The loopback token is for one trusted browser or webview, and every other client is a paired device. Separate user accounts on one host would need authorization per user and per workspace. A remote extension registry would also need distribution, signing and update policies. Local command manifests currently accept data only.

## Editor

The editor uses an accessible textarea over a syntax layer. It keeps UTF-16 offsets against LF text and preserves original line endings on undo. Each path in a workspace root has one shared text buffer. Each thread and group has its own view. The optional group state restores the layout from the workspace snapshot. The legacy tabs array remains the union of open files and active remains the focused path.

The host can call `revealLine(line, column = 1, length = 0)` with one-based coordinates. The length selects a match in UTF-16 units. The find, replace and go-to-line commands target the active editor. TypeScript, JavaScript, HTML, CSS and JSON are colored from Lezer parse trees, and other languages by local lexical rules. [Language services](../packages/editor/language/README.md) run in two lazy workers. One checks TypeScript and JavaScript against the project on disk, with its configuration and installed types, which it reads through the host's `sourceFiles` method. The other serves HTML, CSS and JSON. They provide diagnostics, suggestions with automatic imports, hover, parameter help, go to definition, rename, quick fixes and formatting. Another language is added with `registerLanguage` and `registerService`, which is the seam for plugins. Files above 400,000 UTF-16 units use plain text, and word wrap lays out all rows.

After `bun run build:web`, run `bun scripts/editor-groups.ts` to test an isolated Orbit session with multiple groups, pinning, thread switching and reload. Set `WCB_EDITOR_SHOTS` to an output directory to capture the workbench, split view and tab actions.
