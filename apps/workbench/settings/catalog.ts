import {
  Archive,
  Bot,
  FileDiff,
  Info,
  Keyboard,
  MessageSquareText,
  MessagesSquare,
  Palette,
  PanelsTopLeft,
  Server,
  Settings2,
  Wrench,
} from "lucide-react";
import { commands, type Preferences } from "../../../packages/preferences";
import { permissionLabels } from "../chat/permissions";

export const sections = {
  General: Settings2,
  Appearance: Palette,
  Chat: MessageSquareText,
  "Diffs & pull requests": FileDiff,
  Keybindings: Keyboard,
  Providers: Bot,
  Threads: MessagesSquare,
  Projects: PanelsTopLeft,
  Environments: Server,
  Maintenance: Wrench,
  About: Info,
  Archive: Archive,
};
export type Page = keyof typeof sections;
export const groups: [string, Page[]][] = [
  ["Preferences", ["General", "Appearance", "Keybindings"]],
  ["Conversations", ["Chat", "Threads", "Archive"]],
  ["Agents", ["Providers"]],
  ["Projects & Git", ["Projects", "Diffs & pull requests"]],
  ["Connections", ["Environments"]],
  ["More", ["Maintenance", "About"]],
];
export const scoped = new Set<Page>(["Providers", "Threads", "Keybindings"]);
export type Field = {
  id: keyof Preferences;
  title: string;
  description: string;
  options?: Record<string, string>;
};
export const fields: Partial<Record<Page, Record<string, Field[]>>> = {
  General: {
    Notifications: [
      {
        id: "notificationMode",
        title: "Thread notifications",
        description:
          "System alerts when a thread finishes or fails while W Code is in the background. Applies to this device while W Code is open.",
        options: {
          off: "Off",
          notifications: "Notifications only",
          sound: "Sound only",
          "notifications-and-sound": "Notifications with sound",
        },
      },
      {
        id: "notifications",
        title: "In-app notifications",
        description: "Show a toast when another thread finishes or fails while this app has focus.",
      },
    ],
    Sidebar: [
      {
        id: "hiddenNavigationEntries",
        title: "Navigation entries",
        description:
          "Choose which links appear in the sidebar. Settings always stays visible. Saved on this device.",
      },
      {
        id: "projectGrouping",
        title: "Project grouping",
        description: "Combine matching repositories across environments.",
      },
      {
        id: "projectOrder",
        title: "Project order",
        description: "Order of projects in the sidebar project picker and command palette.",
        options: { updated_at: "Last user message", created_at: "Created at", manual: "Manual" },
      },
      {
        id: "workingSection",
        title: "Working section",
        description:
          "Fold working and monitoring threads into a Working section. They return to the top of the inbox when they need you. Folder view keeps them in their project.",
      },
    ],
    Confirmations: [
      {
        id: "confirmUnpin",
        title: "Unpin confirmation",
        description: "Ask before unpinning a thread from the pinned section.",
      },
      {
        id: "confirmArchive",
        title: "Archive confirmation",
        description: "Ask before moving a thread to the archive.",
      },
    ],
    Display: [
      {
        id: "startSidebar",
        title: "Thread sidebar",
        description: "Choose whether the sidebar opens at startup. Automatic follows the window width.",
        options: { auto: "Automatic", open: "Open", closed: "Closed" },
      },
      {
        id: "reducedMotion",
        title: "Reduce motion",
        description: "Disable transitions and animations in the workbench.",
      },
    ],
  },
  Appearance: {
    Typography: [
      {
        id: "fontSize",
        title: "Editor font size",
        description: "Set the text size for code in the editor.",
      },
      {
        id: "chatFontSize",
        title: "Chat font size",
        description: "Set the text size for messages in a thread.",
      },
    ],
    Editor: [
      { id: "wordWrap", title: "Word wrap", description: "Wrap long lines to fit the editor width." },
    ],
  },
  Chat: {
    Composer: [
      {
        id: "sendShortcut",
        title: "Send shortcut",
        description: "Choose when Enter sends a prompt or inserts a new line.",
        options: {
          enter: "Enter",
          "mod-enter-multiline": "Ctrl + Enter for multiline prompts",
          "mod-enter": "Ctrl + Enter always",
        },
      },
    ],
    "Opening threads": [
      {
        id: "openAtLastMessage",
        title: "Open threads at your last message",
        description:
          "Show your last message at the top with the reply below it, instead of jumping to the end.",
      },
    ],
  },
  "Diffs & pull requests": {
    Diffs: [
      {
        id: "diffColors",
        title: "Diff colors",
        description: "Choose colors for additions and deletions.",
        options: { "red-green": "Red and green", "orange-blue": "Orange and blue" },
      },
      {
        id: "wrapDiff",
        title: "Word wrap in diffs",
        description: "Wrap long lines in the source control diff viewer.",
      },
    ],
  },
  Threads: {
    "New threads": [
      {
        id: "defaultProvider",
        title: "Default provider",
        description: "Choose which local agent to use when you start a thread.",
        options: { last: "Last used", codex: "Codex", claude: "Claude Code" },
      },
      {
        id: "defaultAccess",
        title: "Permissions",
        description: "Default permissions for new threads. Projects can override them.",
        options: permissionLabels,
      },
      {
        id: "effort",
        title: "Reasoning effort",
        description: "Override the reasoning level for new threads.",
        options: { "": "Default", low: "Low", medium: "Medium", high: "High" },
      },
      {
        id: "reuseModel",
        title: "Reuse model and effort",
        description: "Keep the current model and effort when no defaults are set for the same provider.",
      },
      {
        id: "reuseTabs",
        title: "Keep editor tabs",
        description: "Bring the current files into each new thread.",
      },
    ],
  },
};
export type Result = { page: Page; id: string; title: string; terms?: string };
const searchItems: Result[] = Object.entries(fields).flatMap(([page, groups]) =>
  Object.entries(groups).flatMap(([group, items]) =>
    items.map((field) => ({
      page: page as Page,
      id: field.id,
      title: field.title,
      terms: [group, field.description, ...Object.values(field.options ?? {})].join(" "),
    })),
  ),
);
searchItems.push(
  { page: "Appearance", id: "mode", title: "Color scheme", terms: "system light dark" },
  {
    page: "Appearance",
    id: "darkTheme",
    title: "Themes",
    terms: "color palette midnight dark light create edit import export vs code",
  },
  { page: "Providers", id: "codexModel", title: "Codex", terms: "openai model CLI default" },
  { page: "Providers", id: "claudeModel", title: "Claude Code", terms: "anthropic model CLI default" },
  ...Object.entries(commands).map(([id, [title, shortcut]]) => ({
    page: "Keybindings" as const,
    id,
    title,
    terms: "keyboard hotkeys shortcuts " + shortcut,
  })),
  { page: "Projects", id: "project", title: "Current project", terms: "open folder workspace" },
  { page: "Environments", id: "local", title: "Local environment", terms: "machine providers" },
  { page: "Maintenance", id: "diagnostics", title: "Diagnostics", terms: "status refresh CLI" },
  { page: "About", id: "about", title: "About W Code", terms: "version" },
  { page: "Archive", id: "archive", title: "Archived threads", terms: "restore settled" },
);
export function searchSettings(query: string, desktop: boolean) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const items = desktop
    ? [
        ...searchItems,
        {
          page: "General" as const,
          id: "frontend",
          title: "Open custom frontend…",
          terms: "desktop index.html",
        },
      ]
    : searchItems;
  return items
    .filter((item) => {
      const text = [item.title, item.page, item.terms].join(" ").toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .sort(
      (a, b) =>
        Number(b.title.toLowerCase().startsWith(words[0])) -
        Number(a.title.toLowerCase().startsWith(words[0])),
    );
}
