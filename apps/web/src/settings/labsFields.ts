// Row order and search terms follow T3 Code's LabsSettingsPanel and settingsSearch.
import type { Field } from "./catalog";

export const labs = [
  {
    kind: "switch",
    id: "boringSidebarEnabled",
    title: "Boring sidebar (group by project)",
    description:
      "Group sidebar threads into project folders. Pinned threads stay on top, and Snoozed and Settled stay below the folders.",
    terms: "folders project tree classic sidebar",
  },
  {
    kind: "switch",
    id: "twoLineFolderRows",
    title: "Two-line folder rows",
    description:
      "Show folder threads on two lines: the title, then the items you place on the sidebar thread card in Appearance.",
    terms: "boring sidebar folder rows multiline branch pull request details",
  },
  {
    kind: "switch",
    id: "threadGroupsEnabled",
    title: "Thread groups",
    description:
      "In the sidebar, choose Add to Group… or Move to Group… (under Organize if shown). Forks and agent-started threads join automatically. Subagents stay separate.",
    terms: "group related threads sidebar machines organize by topic projects forks subagents",
  },
  {
    kind: "switch",
    id: "sidebarThreadGroupTint",
    title: "Group color background",
    description: "Tint a thread group and its threads with the group's icon color.",
    terms: "thread group tint colour background highlight sidebar",
  },
  {
    kind: "switch",
    id: "broadcastMode",
    title: "Broadcast mode",
    description:
      "Hide detected emails, IP addresses and API keys on screen. Some details may still be visible. Sent and copied text stays unchanged.",
    terms: "streaming screen sharing privacy secrets",
  },
  {
    kind: "switch",
    id: "threadPopoutWindowsEnabled",
    title: "Thread pop-out windows",
    description: "Open a thread in its own window, from its title or right-click menu.",
    terms: "popout pop out detach floating standalone thread window",
    when: ({ popouts }) => !!popouts,
  },
  {
    kind: "switch",
    id: "guestSharingEnabled",
    title: "Guest links",
    description:
      "Share a thread with a guest who watches it live in a browser and sends messages you approve. Manage access in Sharing & access. Turning it off stops every guest link.",
    terms: "share guest invite link teammate watch connect tunnel",
  },
  {
    kind: "switch",
    id: "workflowsEnabled",
    title: "Workflows",
    description:
      "Run multi-step workflows from files in the workflows folder of this server’s W Code home. Open them from the command palette. While off, nothing in that folder runs. Runs wait until it is on again.",
    terms: "workflow durable runs automation steps schedule webhook folder",
  },
  {
    kind: "number",
    id: "workflowSkippedRunsKept",
    title: "Skipped runs kept",
    description:
      "How many skipped runs each workflow keeps in its history. Older skipped runs are deleted. Runs that did something are always kept.",
    terms: "workflow history retention delete old skipped runs webhook",
    unit: "",
  },
  {
    kind: "switch",
    id: "backgroundCompactionEnabled",
    title: "Background compaction",
    description:
      "Prepare context with Codex, Claude and OpenCode 2.3.1+. Codex requires remote compaction v2 and applies changes on the next turn. Claude prepares a copy between turns. OpenCode applies changes the next time its server starts.",
    terms: "compact compaction context window summarize pause codex claude opencode",
  },
  {
    kind: "switch",
    id: "fastWorktreeCheckout",
    title: "Fast worktree checkout",
    description:
      "On a Mac, clone new worktrees from a checkout cached in the W Code home folder instead of writing every file. Uses Git’s normal checkout when it can’t. Turning it off deletes the cache.",
    terms: "fast worktree checkout clone apfs copy-on-write cache macos speed",
    when: ({ fastCheckout }) => !!fastCheckout,
  },
  {
    kind: "switch",
    id: "closeToTray",
    title: "Keep running in tray",
    description:
      "Closing the window keeps W Code running in the system tray, so agents and remote connections keep working. Click the tray icon to open it again. Quit is in the File menu.",
    terms: "tray background minimize hide quit exit system icon",
    when: ({ windows }) => !!windows,
  },
  {
    kind: "switch",
    id: "deleteOldToolCalls",
    title: "Delete old tool calls",
    description:
      "Permanently delete tool calls and reasoning after a subagent is idle for 2 days or another thread for 30 days, and long tool input and output from before a compaction after 2 days. Messages and answers stay. Runs only when the database is over 1 GiB.",
    terms: "database size disk storage cleanup retention tool output reasoning",
  },
] satisfies Field[];
