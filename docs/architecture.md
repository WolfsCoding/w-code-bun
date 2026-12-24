# Architecture

The desktop and browser entry points share a web client and a Bun host. All runtime code is TypeScript, apart from the Windows helper of SnapShots. The only required native shell is Electrobun. No Code - OSS checkout or separate Node server is required.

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
| packages/browser | The pages of the [built-in browser](browser.md), their picture and input, and the tools agents use on them |
| packages/mcp | The MCP server model and its validation, shared by the page and the host |
| packages/editor | File buffers, text input, syntax, commands, search, undo and group state |
| packages/policy | What an administrator decided: reading, checking and applying it |
| packages/themes | Theme library, color derivation, and theme file import and export |
| packages/extensions | Bundled contributions and validation of local prompt manifests |
| packages/snapshots | SnapShots: shared types and prompt text, and the Windows helper that takes the pictures |
| packages/devices | Android emulators and phones through adb, iOS simulators through simctl, and the device tools for agents |
| scripts/web.ts | Local browser entry point without the desktop shell |

## Projects, threads and workspaces

One built-in window and one host serve every project. A project is `{ id, root, name }`, and its id is the canonical path of its folder. Every thread names its `project`, and optionally a `worktree`, the root of a Git worktree of that project. The thread's workspace root is `worktree ?? project.root`. The workbench can have no thread selected (`State.current` is `null`), and then no workspace panel is mounted for the selection. The chat then holds a thread that is not in the state yet. Its first change adds and selects it.

Threads started without a project belong to a project of their own, the `scratch` folder beside the database. `init` names it as `scratch` and `openScratch()` creates it. The workbench leaves it off its project lists until it has threads, and does not remove or archive it. Custom frontends have none.

The host opens one checkout per workspace root. A checkout owns its files, turn journal, search request and Git locks, so two projects never wait on each other: a search in one does not cancel a search in the other, and a restore or rewind is refused only while a turn runs in the same checkout. A root is accepted when it is a listed project, a Git worktree of one, which the host asks Git to confirm, or a repository that `repositories` finds inside either. Such a repository belongs to the same project, and its branches stay put while an agent works in the folder around it.

The host is also the only one that removes a worktree. `createdWorktrees` records the ones it made, and `removeWorktree` takes the fingerprint of a loss the user reviewed. While a removal runs, no agent, terminal or call can start in that folder. See [Removing worktrees](worktree-port.md#removing-worktrees).

`projects`, `addProject(path?, create?)` and `removeProject(id)` manage the list. Without a path the host shows its native folder dialog. A custom frontend always gets that dialog where there is one, whatever path it sends, and it cannot call `browseFolders`, `newProject`, `cloneProject` or `publishProject`: the user picks every folder that code can reach. `addProject` returns the project with its saved threads, preference overrides, unsaved recovery text and running turns. Removing a project ends its terminals and searches and takes it off the list. It is refused while one of the project's threads is running. A folder that a thread of another project still works in, such as a worktree that is also a project, keeps its terminals and unsaved text. The project's saved row stays, so adding the folder again brings its threads back. `persist(state, projects)` names the projects whose threads the state holds, so a project that is not loaded keeps its own. The workbench sends each changed project in a request of its own, so the request size limit applies to one project and not to all of them together.

The SQLite `projects` table keeps one row per project in the shape older builds wrote: that project's threads and recovery text. `projectList` holds the ordered list per frontend, and `workbench` holds the state all projects share, such as the selected thread and the sidebar, and every project's todos by project id. The first start on an older database lists every saved row as a project, stamps its threads with the project and copies the shared state from the most recently used row. Rows are never rewritten in a shape an older build cannot read. A custom frontend in a separate window is named by its build folder and has its own list, state and preferences. One that replaces the workbench is served by the same host and shares all of it.

Preferences are device values plus overrides per project. `preferences(scope, patch, project?)` writes them and returns `{ device, projects }`. The workbench resolves them for the project of the selected thread, and a new thread starts with the defaults of its own project, including its permission mode.

The workbench keeps what belongs to a thread keyed by thread: its panel, search request and results, open diff, editor groups and terminals. Buffers, undo history, the language service and Git status are keyed by workspace root, so threads in the same folder share a file's text and threads in different folders never do. Panels of threads you have visited stay mounted while hidden, which is how a search or an expanded tree is still there when you return.

`savedSessions()` lists the conversations in the folders of Claude Code and Codex, without the sessions of W Code's own turns, and `readSession(provider, id)` turns one into messages. Both only read. A thread with `forkSession` names a session of another conversation in `sessionId`. Its next run copies that session, with `--fork-session` or `codex exec fork`, and the session event then replaces both fields. The copy takes the thread's permissions. A copied Codex session goes on counting from the original's total, so the original's total is what its first turn is measured against. `bun scripts/import-cli.ts` checks this with the installed CLIs and a fake model. A side chat is a thread with `side` and a `parent`, and its first run copies the parent's session the same way, which works while the parent is in the middle of a turn.

## First start and languages

The `setup` table holds one mark. A database without a single table is a new profile and starts as not done. Any other one was used before and starts as done, so an update never shows the page. `init` reports it as `setup`, and `finishSetup()` or the first project ends it. `agentStatus()` asks `codex login status` and `claude auth status`. Only installed and signed in or not leaves the reader, never an account.

The English text of the interface is its own key. `t("Check again")` looks it up in `dist/i18n/<language>.json` and shows the English when there is no translation, so a new text needs no key file. `counted` picks a plural form and `rich` puts elements into a sentence. All three read the language of the moment and must be called while rendering. Tables such as the settings catalog and the command titles stay English and are translated where they are shown, and a settings search matches both. `bun scripts/i18n.ts` reads the source and those tables and lists what each translation lacks. The setup page and Settings are translated. `bun scripts/languages.ts` opens every page of Settings with each text in brackets, which shows a text that nobody passed to `t`.

## Updates

Updates are off until [the release settings](../apps/desktop/release.ts) name a feed and a public key. The app then looks for `<channel>-<platform>-<arch>-release.json` in the feed. This file is W Code's own: an Ed25519 signature over the version, the build and the digest of its archive. Electrobun compares downloads only with a checksum from the same server, so it does the download and the swap but does not decide what is trusted. A release that is unsigned, older, or for another app is dropped before the download. After it, the digest of what Electrobun unpacked must be the signed one, and it is compared again right before the install.

`updateState()`, `checkForUpdate()` and `installUpdate()` are the host's calls. An install is refused while any agent works, and one that starts in the last moment stops the quit. A downloaded update that was not installed goes in at the next start, before a window opens. One failed try is not repeated by itself. `update.json` in the profile remembers both.

To publish, build with `electrobun build --env=stable`, run `bun scripts/release.ts sign artifacts <private key>` and upload `artifacts/`. `bun scripts/release.ts key <file>` makes the key pair. A lost private key means that installed apps can never update again, and a stolen one that someone else can update them.

## Managed policy

[A policy](managed-policy.md) comes from the registry or a file only administrators can write. The shell reads it with `readPolicy()` before it takes the profile and passes it to every host as `policy`. A policy it cannot use ends the start, because an app that ignores it would only look managed. The host refuses turns beyond the limits and writes to locked settings. The workbench gets the policy with `init` and only shows it. Saved settings are never rewritten: `resolvePreferences` puts the policy's values over them each time they are read.

## Frontend protocol

A window gets a fresh loopback origin and a bearer capability in the URL fragment. [The example](../examples/frontend/app.js) removes the fragment and keeps the token in session storage. Requests must come from the same origin. When the user picks a dev server as the custom frontend, the host fetches the page and its files from that server and keeps this origin, so the token never reaches the server. [devServer.ts](../apps/desktop/devServer.ts) checks the checkout's key first and holds a connection open. When that ends the host asks nothing more of the address until the same key answers there. Only the socket for hot updates goes from the page to the dev server directly. The host checks the Host header, the bearer token and the browser origin or same-origin Fetch Metadata when WebView2 omits Origin.

Send JSON arrays of positional arguments to `POST /api/<method>` with an Authorization header containing `Bearer <token>`. [The protocol](../packages/protocol/index.ts) lists all methods. Calls that act in a workspace take its root as the first argument. For example, `init` takes `[]`, `list` takes `[root, ""]`, and `read` takes `[root, "src/main.ts"]`. `init` returns the project list, the shared state and, once, the project named when the app was started. File paths use forward slashes relative to the workspace root. The save version is the content fingerprint returned by read. A null version means create exclusively.

`git` returns the branch and file list plus a checkout snapshot in Git workspaces. Pass a path and `staged` or `unstaged` to `diff` for a scoped patch. Include the original path as the third argument for a staged rename. The one-argument form compares against HEAD. `gitAction` requires the current checkout revision and a stage, unstage or commit request. To stage or unstage a hunk, identify it by ordinal and hash. The host checks the checkout revision, rebuilds the patch for a modified text file and applies the selected hunk only to the index. These writes require a repository root. Commits include the whole index and can run local Git hooks. Use trusted repositories and frontends.

`branches` lists local branches, remote branches and tags, the latest commit first, and takes the recent ones from the reflog of HEAD. `branchAction` checks out, creates, merges, updates, renames or deletes. It accepts only refs that `branches` lists, apart from a typed revision, and returns the files it removed so that their tabs close. A merge with conflicts is aborted, and an unmerged branch is deleted only with `force`. All of it is refused while a job runs in the same workspace.

`push(head)` sends the checked out branch to the same name on `origin` and tracks it. It is refused when `head` is no longer the current commit, and it never forces. `pullDraft(base?)` suggests a title and description from the commits the branch adds to a base. `createPull` pushes the branch, creating it first when a new name is given, and opens the pull request.

The pull request pages reach the service that hosts a repository only through `PullProvider` in `packages/pulls/provider.ts`. The host's `pullProvider(root)` picks it from `origin`. GitHub goes through its CLI, and only there can pull requests be changed so far. A provider acts on the repository of that origin alone. `pullAction(ref, action)` carries every write to an existing pull request. `PullDetail.can` names the writes that the signed-in account may ask for, and the page offers no others. A merge names the head commit the user reviewed, so GitHub refuses it after another push. When GitHub refuses a write, the page shows GitHub's own reason.

`PullDetail.stack` lists the layers of a stack from the bottom up, and is null when they could not be read. In a stack `can` offers `mergeStack` in place of `merge`, because a layer on its own would only merge into the branch below it. Merging and rebasing a stack name the head of every layer the user saw and stop when one has changed. `restack` in `packages/workspace` does the rebase in a temporary clone, away from the user's checkout, and pushes each branch with a lease on the commit the user saw. It runs no hooks and signs nothing, because a signing key can ask for a password.

A review guide is one tool-less model call like the ones for titles and commit messages. The model gets the description and numbered patches as text. T3 Code lets an agent read a checkout of the branch instead, but such a checkout can bring agent settings and hooks of a stranger. `readStops` in `packages/pulls/guide.ts` keeps only files and lines that are in the diff and gives every changed file one place. The host saves the latest guide of each pull request by its address, with the lines it shows, so it can be read after more commits.

A thread that watches a pull request keeps what it was told in `Thread.watching`. The workbench reads each watched pull request every two minutes, and `readWatch` in `packages/pulls/watch.ts` compares the read with that. News are queued as one message in the same state change that records them, so a reload neither repeats nor loses them. A thread that works or has a queue is not read. The rules follow T3 Code: remarks of the signed-in account never wake a thread, and a watch ends after ten messages in a row that brought only remarks, after eight failed reads in a row, when the pull request is merged or closed, and when the user stops the agent or settles or archives the thread. `startWatch` is all another entry point, such as a tool for agents, needs to begin one.

`packages/forges` adds the services besides GitHub. Each adapter answers a `PullService` or `IssueService` for one repository, and `pullsOf` and `issuesOf` turn those into the providers the pages use. An account in the `forgeAccounts` table is bound to the address the user signed in to, and its token is in the credential store under a random name. A Git remote only selects an account, by an exact match of that address, so a changed remote finds another account or none and never decides where a token goes. Requests go only to the server of the account, or to the fixed API address of its service, over HTTPS unless it is loopback, and a redirect to another server is refused. Cursor Origin has no token here: its `origin` CLI signs the requests. `scripts/forge-pages.ts` runs the pages against fakes of every service.

Each thread can run one provider job, and threads in different projects run at the same time. `POST /api/run` accepts a Job, which names its `workspace`, and streams newline-delimited JSON for text, tool steps, approvals, input, session IDs, usage and completion. The host validates the checkout's canonical path and directory identity before provider dispatch. A fresh thread reports this check as **Preparing workspace**. The host records reasoning activity markers without storing reasoning content.

`POST /api/attach` takes an attached file in parts of 8 MiB, with the upload's id, the file's name and the offset in the query, and the same authentication as every other method. The host appends them to `attachments/<upload>/<name>` in the profile and returns the path. Saved threads hold that path and a small preview of an image, never the file. A turn accepts images only as data URLs or from that folder. Claude reads them within one request's limit and may use the folder with its file tools in every turn. Codex gets `--image`. Five seconds after a start the host deletes copies older than a day whose id is in no saved row.

A page reload calls `POST /api/follow` with `{ "workspace": "<root>", "id": "<thread>", "turnId": "<turn>" }` and the same authentication as `run`. The host streams journal entries in sequence order and waits for new entries after reaching the end. This restores pending requests without submitting another job or advancing queued prompts. The original and replayed streams use the same recorded start and finish times. Closing either connection leaves the job running. Explicit stop and host shutdown cancel the process. During shutdown the host queues the interruption for connected clients before closing SQLite and allows up to 1.5 seconds for the HTTP responses to finish. Forks use separate provider sessions.

MCP servers come only from Settings, never from a project folder. The host keeps them in the `mcpServers` table and their secret values in the credential store, and the page only learns that a value is set. A turn that can write gets the enabled servers of its project. Read-only turns and generated text get none. Codex receives them as config overrides, with secrets in its environment and hidden from the agent's shell. Claude Code receives a file in a temporary folder only the user can open, deleted once its servers have started, when the turn is stopped and when the app closes. The folder is named after the app's process, and a start deletes the folders of processes that ended without doing so. Approval requests and questions are shown without the secrets. Supervised and Auto-accept edits ask before every MCP tool, and Auto leaves it to the agent's own reviewer. `scripts/mcp-cli.ts` checks this against the installed CLIs without contacting a provider.

The host signs in to MCP servers itself, so both agents share one sign-in and neither keeps it. `packages/mcp/oauth.ts` finds the provider, registers a client and exchanges the code with PKCE. The provider answers to a listener on 127.0.0.1 that exists for one sign-in, accepts one answer with the right state and closes after ten minutes at the latest. Discovery documents must name the server and provider they came from, redirects are not followed, and a client secret the user entered goes only to a provider the user named or to the server's own origin. The grant lives in the credential store, split over entries when it is too large for one, and the row keeps their keys. It is renewed before a turn when it has less than five minutes left, not during one, so a long turn can outlive its token. Settings also offers the servers in `.claude.json` and Codex's `config.toml`. The host reads these files only while that page asks, never writes them, and leaves the values written in `env` and `headers` out of its answer.

Hidden skills travel with the MCP servers of a writable turn. Codex gets them as `skills.config` and Claude Code as `skillOverrides`, which both rank above the user's and the project's own settings. Codex goes by the name in `SKILL.md` and Claude Code by the folder's, so `disabledSkills` holds both.

Every writable turn of the built-in workbench also gets W Code's own MCP server, `w-code`, at `POST /mcp` on the host's loopback port. Each run has its own token there, which ends with the run. The page's token does not open it, and a request with an `Origin` header is refused. What a tool may do follows from the run its token belongs to. `agentServer.ts` sorts calls into three kinds: reading, changes within the app and the run's own checkout, and changes that reach other folders or other people. The second kind asks the user in Supervised and Auto-accept edits, and the third in every mode but Full access. The host asks through the thread's own approval card, so this works with `codex exec` too, and neither CLI asks a second time. A thread or task an agent starts never gets a wider mode than its caller, and a message only goes to threads within that mode. `HostOptions.agentTools` adds tools.

The host starts the turns agents ask for, as it does for scheduled tasks. A new thread waits in the `agentThreads` table until a saved state holds it. The page asks `agentEvents(seen)` for new threads, turns in threads it already has, links and project changes, and joins the turns through `follow`. At most eight turns that agents started run at once.

`packages/agents/subagents.ts` follows the agents Claude Code and Codex start by themselves. It reads each line of the CLI before the provider's parser, keeps what a subagent does out of the conversation, and adds a short summary to the tool call that started it (`ToolStep.subagent`). Read-only turns are not followed.

`request_secret` shows a card whose values travel through a method of their own, `respondSecret`. The host writes them to files and answers the agent with the paths, so no event ever holds a value. Every event of a writable turn is also searched for the values that still have a file, along with the secrets of its MCP servers.

A secret written as `op://vault/item/field` is read by `packages/host/onePassword.ts`, which runs `op read` with the reference as its last argument and a limit of 45 seconds. The host checks the syntax of the reference and the account first, so neither can add an option. Cards and attached secrets read it when they are saved and write the value to the file. MCP servers store the reference and read it when a turn starts or a sign-in needs the client secret. Those values stay in the host's memory until a server is saved again, because each read can ask the user to unlock 1Password. Tests pass `HostOptions.onePassword`, a stand-in for the CLI.

For `stageLines` and `unstageLines`, pass the hunk identity and a nonempty array of unique zero-based positions among the hunk's added and removed lines in unified order. For multiple hunks in the same file, pass `hunks` in file order with individual identities and line positions. The server verifies all selections, adjusts offsets and applies one partial patch reconstructed from Git. It rejects stale revisions, unsupported file types and selections that cannot preserve a missing final newline.

SQLite stores the journal by workspace scope, thread and turn. Unless a turn is read-only, the host snapshots Git-visible text before invoking the provider and again after exit, including explicit stop. Limits include 3,000 files, a 16 MiB budget and a three-second file scan. Ignored untracked files and common credential paths are skipped. The database may still contain sensitive source text. A restart can compare an interrupted baseline to the newly opened checkout. Concurrent or subsequent edits may appear in that comparison. The review dialog can restore one file or all recorded text changes in that turn, including removal of files created during the turn. It blocks dirty buffers and lists each operation before confirmation. The host rejects active turns and checks every affected path before writing. Before restoring, the host commits a list of planned writes in SQLite. Retrying after a crash skips paths already at the requested version. Only a recorded restore or pending write gives Undo permission to change that path. An independent revert made before Restore stays untouched. A file matching neither recorded version blocks the batch. Each write checks the path again. The journal tracks restores so Undo survives a reload. A failed operation attempts to reverse earlier writes and reports paths that could not be rolled back. Filesystem changes and SQLite cannot commit atomically across a crash. When recreating a POSIX file, new checkpoints retain ordinary permission bits subject to the process umask. They omit special bits and ownership. Older checkpoints use default creation permissions. Recovery excludes permission-only changes, empty directories, Git staging and provider history.

When Restore or Undo replaces an existing file, the host records the temporary file’s random name, file identity, writer process and intended checkpoint side before writing bytes. On reopening that workspace, the host removes a leftover only if the writer has exited, the file identity matches and the bytes still match a prefix of that checkpoint version. It never scans for temporary files by pattern. A crash before registration can leave an empty file. Ordinary saves and newly created files fall outside this recovery step.

Call `previewCheckpoint(thread, turn, path, target)` for the ordered list of paths that need writes. Pass this list as the final argument to `restoreCheckpoint(thread, turn, path, target, expected)` so a change to the write set invalidates the confirmation. Pass `null` for a batch, `"before"` to restore or `"after"` to undo recorded restores. Batch Undo only considers paths marked restored. Hosts still accept the four-argument call from older frontends. This replaces the earlier `restoreFile` request.

The workbench holds the current state in memory and saves one snapshot, which the host splits into a row per project and the shared row. Clean files are checked on tab activation and agent completion. Dirty files retain local edits, and stale saves are rejected. Simultaneous editors in separate processes should use separate profiles to avoid competing state writes.

The same holds for two pages of one host: each saves whole projects from its own memory, so the later save drops what the other page did. A thread's own window therefore keeps no state. `popOut(thread)` opens the workbench at `/?thread=<id>`, which renders only the conversation. The main window sends it what changes over a `BroadcastChannel`, carries out what it asks, and stays the only one that saves and runs agents. The small window holds a Web Lock while it lives, so the main window learns that it closed or crashed.

Search matches unsaved files locally. A replacement preview captures the exact text of affected dirty buffers. The workbench checks those snapshots and all affected disk versions before starting writes. In a mixed batch it saves clean files first, then applies the buffer changes together with one undo entry per file, including recovered files without a mounted editor. Dirty buffers stay in memory until the user saves them. If a mixed batch fails, the workbench attempts to reverse earlier disk writes in reverse order, skipping files with newer edits. Disk-only batches can leave partial results after a late failure.

The Usage dialog counts tokens the providers reported, one `turnUsage` row per turn with its thread, provider, model and time. Rows stay when a turn is rewound or its thread is deleted, and the first start on an older profile fills the table from the turn journal. A resumed Codex session reports its running total, so `codexSessions` keeps the last total of each session and a turn gets the difference. `usage()` returns the rows of every project, and `archivedThreads()` the threads of archived projects, which the workbench does not hold. The dialog adds usage that exists only on saved messages, which has no date when the message has none and then counts in All time only. Costs are an estimate: `modelPrices()` takes list prices from LiteLLM's public table, which the host downloads at most once a day without naming a model, and the dialog multiplies them with each turn's tokens. Higher rates for long contexts are not applied, and a model without a price is shown as unpriced.

`usageLimits()` asks the installed CLIs for the account's windows, `codex app-server` with `account/rateLimits/read` and Claude Code with a `get_usage` control request. Neither sends a prompt, and a CLI that does not answer gets a message in place of numbers. Next to the account's own windows, a window of a single model is listed with the model's name when the CLI gives one: Claude's `model_scoped` entries and `weekly_scoped` limits, and the entries of Codex's `rateLimitsByLimitId` that carry a `limitName`. Any other shape is left out. Only labels, percentages, window lengths, reset times and the number of banked resets with their next expiry leave the reader. `redeemReset(provider, option)` spends one banked reset after a confirmation in the dialog. A try without an answer keeps its idempotency key for the next one, so it cannot spend two. Codex takes it through `account/rateLimitResetCredit/consume`. Claude Code offers resets only on its interactive `/usage` screen, and Anthropic's API only to that client. So `packages/agents/claudeResets.ts` reads the CLI's access token and organization from its config folder and makes the same requests under the CLI's user agent, as T3 Code does. These endpoints are undocumented and rate limited. On a 429 the resets last read stay listed, and when none were read the dialog says so. On macOS the token is in the keychain, which is not read, so there are none. The host keeps an answer for a minute, so the workbench can ask at its start, every five minutes while its window is visible, and when the dialog opens, and only the dialog's Refresh starts the CLIs again within that minute. The ring at the bottom of the thread rail shows the highest used share among those windows and stays empty while none is known.

## Agents

[The provider interface](../packages/agents/provider.ts) is all the host knows of an agent. A new one adds its ID, name and permission modes to `packages/agents/providers.ts`, implements `AgentProvider` and joins `agents` in `packages/agents/index.ts`. It lists only the modes it can hold its agent to. No other one is offered, and `runAgentWith` refuses it. `run` works through one turn: it starts the process, reports `AgentEvent`s, puts open permissions and questions to `input.ask`, offers a way to steer, and leaves no process behind. The optional `commands` lists what the agent runs for a message that starts with `/`. Such a message reaches `run` as it was typed.

A provider can have several accounts. `packages/host/accounts.ts` keeps how each one is started in the `accounts` table: the program, launch arguments, variables and the folder of the CLI's sign-in. A provider only sees the resulting `Launch`. The first account has the provider's ID, cannot be removed and is what a thread without `account` uses. An added one gets `CODEX_HOME` or `CLAUDE_CONFIG_DIR` set to a folder in the profile, and none of the API keys the app was started with. A thread, turn and scheduled task name their account, and nothing falls back to another one when it is off or removed. Secret variables are in the credential store. The host takes them out of events, requests and errors, which needs at least eight characters. `packages/agents/accounts.ts` refuses the launch arguments and variables that are known to loosen a permission mode: Claude Code takes a fixed list of options, and Codex takes `-c` settings, which come before the ones W Code Bun sets. A program the user names is not checked, and Settings says so. Only the built-in workbench can change accounts. A custom frontend sees their names.

`packages/agents/clis.ts` says how each CLI is installed, signed in to and updated: the vendor's installer script, and otherwise the CLI's own commands. `packages/host/clis.ts` runs one of them at a time, and only when the request holds the exact text Settings showed. Its output is kept in memory for the dialog, without the account's secrets or what the user typed into it. Installing and updating need every turn of the provider to be over, in all windows of this process, and no new one starts until they are done. A CLI in use elsewhere, such as in a terminal, is not noticed. Opening the Providers page starts each CLI for its version and sign-in, and reads the newest version from the vendor at most once an hour. An installer changes the PATH of new processes only, so the app also looks in the folders the installers use.

Claude Code runs in print mode with stream-json in both directions. Codex runs through `codex app-server`, one server per turn. The permission mode is enforced against each agent's own setup, which could otherwise loosen it:

- Below Full access, Claude gets a policy in its first message and refuses to start without it. Under it only the mode decides: allow rules of settings, skills and agents count for nothing, and hooks do not run. An agent file can still name a looser mode for its agent, so in Supervised a hook answered by the host turns that back into a question. Print mode trusts every folder. So the servers of a project's `.mcp.json` stay off, and a project's settings are left out when they hold a key that `claudeSetup.ts` does not know as harmless.
- Codex loads a thread read-only and gets its sandbox and approval policy with the turn, so a goal cannot go on before they apply and no project becomes trusted by itself. Below Full access hooks, plugins, apps and `notify` are off, and every MCP server asks. Codex applies saved allow rules in every mode and has no switch for it. The host reads the rule files, shows the rules on an approval card and does not start without a yes.

Antigravity, Kiro, fx and the agents a user adds share one client for the Agent Client Protocol, `packages/agents/acp.ts`. `acpAgents.ts` holds what differs: the command, the option that sets the mode, and the CLI's own commands. Each turn starts the agent, opens or resumes the session, picks the model, sets the mode last and only then sends the prompt. An agent without the option, or one that answers with another value, gets no prompt. `antigravity` asks in Full access too, and the client answers. A lasting permission is only given when the user says yes to it. The client offers the agent no files and no terminals. The model list and commands come from a session without a prompt. An added agent is an account of the provider `acp`, which has no first account and no way to enforce a mode. Settings and the permission menu say so.

A run ends when the agent rests: with no message unread, no subagent at work and no goal to pursue. A subagent's `subagent`, `subagentText` and `tool` events carry its ID. They are in the turn's journal, and the thread's own work leaves them out.

`init` names in `cutShort` the threads whose last turn ended with the app and should go on. `packages/host/continuations.ts` holds the rules: the session is still the thread's own, nothing waited for the user, and the thread did not end this way three times within five minutes. The frontend starts those turns, with `CONTINUE_PROMPT` as the message. It does the same for a thread with `resumeAtReset` once the reset time in the `limit` of its last error has passed.

A reply is untrusted text. The workbench reads it as Markdown, drops its HTML and opens links only on a click. A remote image loads straight from its address when it scrolls near, as in T3 Code, so its server learns the user's IP address and that the reply was read. It gets no referrer. A local image goes through `replyImage`, which refuses network paths, files over 10 MB and files whose bytes are not an image. A custom frontend can read images only in its workspaces. Mermaid blocks and math are drawn in the page, by renderers that load with the first reply that needs them. Links, images and styles are taken out of the drawings, and a block that cannot be drawn stays code.

An agent can show an HTML page above its reply. `packages/host/htmlRender.ts` is the tool, for the MCP server the host gives to agents. It puts local images into the page, stores it in the `frames` table and returns its random id, which stays in the transcript as the tool's output. Without Full access it reads only files in the project. `/frame/<id>` serves the page to anyone who knows the id, and to nobody with rights: its policy has a `sandbox` directive, so its origin is opaque even outside a frame, and it can load from `https:` and data only, never from the host. The workbench may frame nothing but `/frame/`, so a page cannot leave for another address.

The workbench reads a few messages from a frame: its height, a link the reader clicked, and Escape. A page that grows with its frame is held still. Once the reader has used a page, Chromium lets it take the focus back at any time, and it would get what they type next. `frameFocus.ts` returns the focus and stops a page that keeps trying. A single key can still get through before that. A page can send what it knows to any `https:` server, as with remote images.

A tool of an MCP server can have an app, a page of the server that shows the result. The CLIs report the call but not the page, so `packages/host/apps.ts` connects to the server itself, in a second process for a stdio server, and closes it after five idle minutes. Claude Code says which tools have an app. For Codex the first call to a server finds out. The page is kept in `frames` with the arguments and the result, secrets removed, and is served like an agent's page, except that it may load only from the domains its server names and never from the host. The workbench answers its messages in `appHost.ts`, as MCP Apps defines them. An app can call the tools and read the resources of its own server, for as long as that is set up as it was. A tool that does not call itself read-only runs only after the user allowed it, and text for the agent goes to the draft after a question. Both, and links and full screen, need a click in the app first, so an app cannot ask again and again. Saving files, adding to the model's context and the camera, microphone, location and clipboard are not offered.

## SnapShots

Electrobun registers the global shortcuts. Everything else about a capture is in `packages/snapshots/windows/snapShot.cs`, which PowerShell compiles and runs while SnapShots are on: Electrobun 2.0.8 cannot tell which window is in front, listen for two modifier keys or draw a window by itself, and its `Screen.captureRegion` crashed the app on this WebView2 setup. The helper answers one JSON line per request and ends when its stdin closes. It captures only on a shortcut, leaves out password fields, and gives a part of the screen the name of an app only when that app's window is all it shows.

A picture stays in memory until the page takes it with `snapShots(seen)`, a long poll that drops everything up to `seen`. From there it is an attachment of the draft, saved with the thread like any other. The words of the captured window reach the agent as one line of JSON that the prompt calls untrusted.

## Devices

`packages/devices` runs the `adb`, `emulator` and `xcrun simctl` it finds, and only after devices are turned on and a panel or an agent asks for them. The page follows the list with `devices(seen)`, a long poll like that of SnapShots. The screen is a series of still pictures from `deviceFrame(id)`, each requested after the last one arrived and only while the view is visible. Positions are thousandths of the screen, so they hold for a picture of any size.

Emulators that W Code starts have no window of their own. They are turned off when devices are turned off or the app closes, and the adb server too if W Code started it. What was running before stays. The app can exit right after its window closed, so these last commands are started at once and detached.

`deviceTools(devices)` returns the tools for agents. They are offered only with **Agents can use devices** on, and each works only on the device its own thread shows. Acting on an emulator has the effect `app`, and acting on a phone `outside`, because it holds someone's own data and accounts. A phone is never turned off.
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

Only the static files, the public descriptor, `POST /pair`, `POST /guest/join` and the pages agents show in a reply answer without a session. A frame cannot send one, and the random name of such a page is only in its thread. The descriptor holds the computer's name, a random id and the relay key, so an app can tell that it reached the machine it paired with before it sends a session.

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
## Scheduled tasks

A scheduled task is a prompt, a project and a schedule. The host keeps tasks and their runs in SQLite and starts them itself, only while the app is open. `packages/tasks` works out the slots, and `packages/host/tasks.ts` holds the one timer. Each slot is written before its agent starts, so a restart cannot run it twice. A slot missed while the app was closed or the computer slept is recorded as skipped and not made up.

A task starts a new thread for each run, or continues one thread. A continuing run uses that thread's session, workspace, model and permission mode. The host does not write saved threads. It starts the turn, `taskEvents` names it under `continued`, and the workbench adds the turn's messages while it follows it. A turn whose window is closed is merged from the journal at the next start.

One thread never runs two turns. A run that finds its thread working waits, and starts after that turn and the prompts the user has queued there. Only one run of a task waits: a later slot is skipped until it has started. A waiting run does not survive a restart. A run is skipped when its thread is archived, and a settled or snoozed thread becomes active again. Deleting a thread deletes the tasks that continue it. A thread that was switched to Full access after the task was saved gets no run until the task is saved again, with the warning shown.

### Webhooks

A task can start on a webhook in place of a clock. `packages/host/webhooks.ts` gives each such task a random secret of 32 bytes, and its address is `/hooks/<task>/<secret>` on a listener of its own. That listener is apart from the workbench's server, is bound to `127.0.0.1` and is open only while a task has a webhook. Its port is kept in the profile, so an address outlives a restart. If another program holds the port, the listener uses a different one until the next start and the dialog says so. `taskWebhook(id, replace?)` reads the address or makes a new secret. No other answer carries it.

The listener takes POST requests, up to 60 a minute and 1 MiB per webhook. The secret is checked before the body is read. A wrong one gets 404, a task that is off or paused 409, and a request over a limit 429. A request that does not meet the task's condition gets 200 and starts nothing. Accepted requests get 202 and run one after the other, with at most five waiting and a limit of runs an hour that the user sets. That limit also stops an agent that calls its own webhook. A request that waits does not survive a restart.

The payload is untrusted. The prompt names the parts it wants as `{{body.title}}`, `{{headers.name}}` or `{{query.name}}`. Each value is framed by tags with a random name, characters that a CLI could read as a file, skill or command are defused, and the agent is told that the text is data. This lowers the risk of injected instructions and does not remove it, so the dialog warns about it next to the permission mode.

`startHost` returns `webhook(request)`, which answers a request that reached this computer another way. It runs the same checks as the listener. Whatever carries requests from outside should pass them there, keep the path and leave the listener on loopback. `address` in `webhooks.ts` is the one place that writes the origin of an address.

### Workflows

A workflow is a task with 2 to 10 steps, so schedules, webhooks, the pause and the history are those of tasks. It can also run only by hand. Each step has a prompt, provider, model and permission mode of its own, and starts a new thread through the host like any run. The next step starts when the one before it completed. A step that fails or is stopped ends the run. There are no loops, and a workflow never overlaps itself.

A prompt takes the last message of the step before as `{{previous}}`, and that of any earlier step as `{{steps.1}}`. A result is cut at 20,000 characters and a filled prompt may have 100,000. Results stand in tags with a random name. If a webhook started the run, they count as untrusted like the request itself.

`packages/host/taskSteps.ts` keeps each step with its thread, outcome and result, and `stepResult(run, step)` reads one. The project, its folder and the provider are checked again before every step. `stopTask(id)` stops the running turn, starts no further step and drops the runs that wait. Pausing or editing a workflow does not change a run that has started. Removing it keeps the current turn and starts no other. After a restart the run is marked as interrupted and does not go on.

## Boundaries for future work

The loopback token is for one trusted browser or webview, and every other client is a paired device. Separate user accounts on one host would need authorization per user and per workspace. A remote extension registry would also need distribution, signing and update policies. Local command manifests currently accept data only.

## Editor

The editor uses an accessible textarea over a syntax layer. It keeps UTF-16 offsets against LF text and preserves original line endings on undo. Each path in a workspace root has one shared text buffer. Each thread and group has its own view. The optional group state restores the layout from the workspace snapshot. The legacy tabs array remains the union of open files and active remains the focused path.

The host can call `revealLine(line, column = 1, length = 0)` with one-based coordinates. The length selects a match in UTF-16 units. The find, replace and go-to-line commands target the active editor. TypeScript, JavaScript, HTML, CSS and JSON are colored from Lezer parse trees, and other languages by local lexical rules. [Language services](../packages/editor/language/README.md) run in two lazy workers. One checks TypeScript and JavaScript against the project on disk, with its configuration and installed types, which it reads through the host's `sourceFiles` method. The other serves HTML, CSS and JSON. They provide diagnostics, suggestions with automatic imports, hover, parameter help, go to definition, rename, quick fixes and formatting. Another language is added with `registerLanguage` and `registerService`, which is the seam for plugins. Files above 400,000 UTF-16 units use plain text, and word wrap lays out all rows.

### Previews

A tab shows images, PDFs, audio, video and fonts as what they are. Markdown, CSV, TSV, HTML, SVG and Jupyter notebooks open as source and switch to a preview, and `rendered` in the group state lists the files that show one. Markdown, tables and notebooks follow the shared text buffer, unsaved edits included. The other kinds show the saved file. Files over the editor's size limit can still be previewed.

Files in a workspace are untrusted, so they never share the origin that holds the session token. The host opens a second loopback port that only serves files, read-only. `previewFile(root, path)` returns an address there with a random key for the workspace, and the session token is never sent to that port. The server takes the same paths as the editor, without links that lead outside, and stops serving a workspace when it is removed. Only the workbench may frame these files or read them in a script.

- **HTML** runs its scripts in a sandboxed frame with an origin of its own and no storage. It loads files of its workspace and `https:` addresses. It cannot read the workspace's files as data, reach the host or any other `http:` service, submit forms, open windows or navigate the workbench. A page can contact web servers, so its preview starts only when the user asks for it.
- **SVG** is drawn as an image, which runs no scripts and loads nothing.
- **PDF** uses the browser's viewer, which does not start in a sandbox. Its response is typed as a PDF and cannot be taken for a page.
- **Markdown** leaves out raw HTML. Images from the web become links, so opening a file contacts no server.
- **Notebooks** show the saved outputs as text or images. Code never runs, and an output that exists only as HTML is named but not shown.

After `bun run build:web`, `bun scripts/previews.ts` checks this in Chromium, including a page that tries to reach the workbench and one stuck in a loop.

### Checks

After `bun run build:web`, run `bun scripts/editor-groups.ts` to test an isolated Orbit session with multiple groups, pinning, thread switching and reload. Set `WCB_EDITOR_SHOTS` to an output directory to capture the workbench, split view and tab actions.
