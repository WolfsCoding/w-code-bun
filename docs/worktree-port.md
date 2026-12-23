# Local worktrees and remaining port work

Open a repository root and choose **Worktrees** in the footer or **Manage Worktrees** in the command palette. **Ctrl+Shift+L** (Cmd on macOS) opens the picker outside the editor and terminals. Search by branch, folder or commit, move with the arrow keys, and press Enter. Escape backs out of creation and then closes the picker.

**New Worktree** creates a new local branch at the displayed commit. Refresh if the base changed. Git writes a checkout under a sibling `<main project>.wc-worktrees/<random id>` directory. The original checkout, uncommitted changes and threads stay in place. Use a trusted local repository. Git checkout can use locally configured file filters.

Project actions with **When a worktree is created** then run in it. See [the terminal](terminal.md).

Opening a worktree selects the most recent thread that works in it, or starts one. The thread belongs to the same project and names the checkout as its `worktree`, so its Explorer, Search, Source Control, terminal and agent all work there. Nothing opens a second window or host. Built-in worktree access extends to registered checkouts of the same repository. The host checks membership, canonical root and common Git directory on open, and again when a saved thread names a worktree after a restart. Custom frontends do not receive this capability. An approved build window reloads after a changed `index.html` stabilizes. Its frontend must retain the session token across reloads as in the example.

## Removing worktrees

The bin beside a worktree reviews and removes it. The bin in the title of the picker lists every worktree W Code made for the project, where several with nothing to lose can go at once. Before anything is deleted, the review names every uncommitted, untracked and ignored file, unsaved editor text, repositories inside the folder, and the commits no other branch, tag or remote has. The branch stays unless **Also delete the branch** is ticked. A thread whose worktree is gone keeps its conversation and offers **Restore worktree**, which checks its branch out at the same path again. Files that no commit had do not come back.

W Code only removes a folder it made. The host records each worktree it creates in this profile, with the identity of its folder. Worktrees made by Git, by another app or by an older build are left alone. It also refuses the main checkout, locked and nested worktrees, an unfinished merge or rebase, a folder that is a project of its own, and one where an agent works or a terminal is open.

The review carries a fingerprint of every name, size and time in the folder. Removal compares it again, moves the folder aside in one step, and compares once more before Git drops its record. If anything changed or something holds the folder open, it goes back. Deleting unlinks junctions and links and never follows them. A removal cut off by a crash is undone or finished at the next start.

**Settings → Worktrees → Cleanup** can do this on its own. It is off by default. Once an hour it takes the worktrees its rules pick, and only those with nothing to lose: an ignored folder such as `node_modules` keeps a worktree too, and branches always stay. The open thread, pinned threads and threads with an unsent message keep theirs.

## Integration and verification

The picker follows W Code's `extension.ts` worktree menu and `project.ts` status check. **Modified** includes staged, unstaged and untracked files. Ignored files and unsaved editor buffers do not count. Missing, locked or unavailable checkouts have separate labels. Refresh rescans the checkouts.

**Copy this request to a local draft** is off by default. When available, review the entire displayed request for secrets before opting in. Only the last saved user request is eligible. The host excludes long or non-prose messages, known session IDs and common credential patterns. These checks cannot identify every secret in ordinary prose. A fresh Supervised thread opens with the reviewed text unsent. The source conversation and its files stay unchanged. Look for **From this thread** in the source picker or **Source checkout** in the new checkout.

- `Info.worktrees` gates the UI. `worktrees(thread?)` returns checkout status, local branch tips, link labels and an optional context preview for the current thread. Only `openWorktree({kind: "create", branch, ref, commit, context?})` can carry the returned `{thread, text}` pair. The host verifies it again against the saved source before creating a checkout. Existing-checkout opens accept only a path. Both return `{ root, draft? }`: the verified root of the checkout, and the reviewed request when one was copied.
- SQLite stores the local checkout relationship. The reviewed text goes back to the workbench in the reply and becomes the draft of the new thread. No provider session, history, permissions, credentials, editor state or attachments are copied from the source thread.
- A checkout is keyed by its canonical root, which is also the provider working directory and the scope of its turn journal.
- Run `bun run check`, `bun test`, `bun run build:web`, then `bun scripts/worktrees.integration.ts`, `bun scripts/worktree-removal.ts` and `bun scripts/worktree-setup.ts` with an optional screenshot directory. The browser tests use disposable repositories and no provider calls.

## Prioritized comparison

This inventory compares the replica at `0daeb6b` plus this branch with the local source trees, including local edits. It describes integration boundaries, not the status of other branches. P0 covers isolation and continuity of work, P1 covers daily workflows, and P2 covers specialized features. Ownership names are coordination keys. A proposed owner indicates a follow-up that still needs scheduling.

Source keys in the table are relative to W Code `091905a84ff` and T3 Code `05006a85a`. W refers to `apps/desktop/extensions/wc-threads/src`, T to `apps/web/src/components`, and S to `apps/server/src`. Replica evidence names files under `apps/workbench` unless a package is specified.

| Priority and ownership | Source evidence | Baseline difference and remaining check |
| --- | --- | --- |
| P0 · other, chat, threadbar | W `worktreesLaunch.ts` and `project.ts`, T `WorktreeBaseBranchPicker.tsx` and `chat/useWorktreeSetup.ts` | `main.tsx` created all threads in one checkout. This branch opens separate verified hosts. Pending draft-to-worktree binding, existing thread migration, grouped project history and recovery of missing checkouts still need coordination. |
| P0 · manager, chat | W `queue.ts`, `requests.ts`, `plans.ts`, T `chat/QueuedRunsControl.tsx`, `chat/ComposerPendingApprovalActions.tsx`, S `orchestration-v2` and `checkpointing` | `packages/agents` streams text, status and session IDs. Durable runs, steering, approvals, plan review and checkpoint restore require protocol events beyond the original job stream. |
| P0 · connect, manager | W `remoteMachines.ts` and `wcConnect.ts`, S `peer`, `relay`, `auth` | `packages/host` only authenticates a local browser. Pairing, scoped grants, revocation and reconnection need a separate transport. Never forward a local launcher URL. |
| P1 · other, settings, terminal | W `worktrees.ts`, `worktreesActions.ts`, T `WorktreeRepositoriesControl.tsx`, `ProjectScriptsControl.tsx` | Local bases only here. Remote base selection, multiple repositories, layout approvals, sparse checkout, setup and settle actions, submodules and cleanup policies need explicit preference and terminal integration. |
| P1 · navigation, dialogs, settings, threadbar | W `threadKeybindings.ts`, `sidebar.ts`, T `CommandPaletteProjectItems.tsx`, `ConfirmDialogHost.tsx`, T3 `packages/shared/src/keybindings.ts` | `main.tsx` had a fixed shortcut map and one project row. Reconcile recents, scoped remapping and focus guards. This branch maps T3's previous-worktree key to a searchable picker. It leaves Ctrl+Shift+X with Extensions and Ctrl+Shift+G available for source control. |
| P1 · threadbar, navigation | W `inbox.ts`, `sidebar.ts`, T `Sidebar.tsx` and `ThreadPopoutHost.tsx` | `chat.tsx` listed pinned and settled rows in one root. Check multi-project navigation, snooze, unread state, groups and pop-outs. |
| P1 · editor, explorer, search | W `tools.ts`, `search.ts`, T `files/BinaryViewer.tsx`, `search/ProjectContentSearchDialog.tsx`, S `workspace/WorkspaceSearchIndex.ts` | `panels.tsx` and `packages/editor` used one editor group, text-only reads and a literal results list. Coordinate tab identity on moves, splits, previews, replacement and ignored-file handling. |
| P1 · changes, pulls, issues | W `gitActionsRepository.ts`, `forge.ts`, T `DiffPanel.tsx`, `pullRequest/PullRequestActionsMenu.tsx`, `issue/IssuesPage.tsx` | `packages/workspace/git.ts` exposed status and diff. Staging, reviews, CI and issue actions belong to their panels. Recheck all operations against the selected checkout. |
| P1 · terminal, manager | W `worktreesActions.ts`, T `PersistentThreadTerminals.tsx`, S `terminal` | No terminal method existed in `packages/protocol`. Verify PTY lifetime, cwd and teardown per host before adding lifecycle actions. |
| P1 · other, settings | W `liveFrontend.ts`, `frontendSource.ts`, T3 `apps/desktop/src/app/DesktopCustomFrontend.ts` | `apps/desktop/main.ts` already supported trusted directories. Rebuild reload, T3's saved selection and its restore menu are in. `bun run dev:web` rebuilds in place of T3's Vite dev server. W's CSS hot swap and T3's dev-server proxy are absent. |
| P2 · proposed other, chat, settings | W `browser.ts`, `devices.ts`, `usage.ts`, `speech.ts`, T `preview/PreviewChromeRow.tsx`, `device/DeviceControlsRail.tsx`, `usage/UsagePage.tsx`, `chat/ComposerSpeechButton.tsx` | No preview, device, metering or speech APIs in `packages/protocol`. These need actual services and explicit permissions before UI controls. |
| P2 · proposed manager, other | W `automation.ts`, `migration.ts`, T `workflows/WorkflowInbox.tsx`, S `scheduledTasks` and `mcp` | The SQLite snapshot and prompt manifests in `packages/host` and `packages/extensions` do not supply scheduling, workflow execution, import or MCP services. |

The W Midnight picker uses the `quickInput`, `input` and `widget.border` colors from W's `apps/desktop/extensions/theme-defaults/themes/wc-midnight.json`. The centered creation dialog follows the measured 468 px project confirmation width and separate action area. The worktree picker itself was compared to source, with no matching upstream worktree screenshot available.
