import {
  Archive,
  Bot,
  CalendarClock,
  Camera,
  FileDiff,
  FlaskConical,
  FolderTree,
  GitBranch,
  Info,
  Keyboard,
  MessageSquareText,
  MessagesSquare,
  Palette,
  PanelsTopLeft,
  Plug,
  Server,
  Settings2,
  Smartphone2,
  Workflow,
  Wrench,
} from "@w-code/icons";
import { serviceIds, services } from "@w-code/forges/services";
import { projectKeys, type NumericKey, type Preferences, type Scope } from "@w-code/preferences";
import { commandIds, commands } from "@w-code/preferences/keymap";
import { snapShotSounds } from "@w-code/snapshots";
import { languages } from "@w-code/preferences/languages";
import { browserSettings } from "../browser/settings";
import { permissionLabels } from "../chat/permissions";
import { numbered } from "../i18n";
import { lower } from "../palette/match";

export const sections = {
  General: Settings2,
  Appearance: Palette,
  Chat: MessageSquareText,
  "Diffs & pull requests": FileDiff,
  Hotkeys: Keyboard,
  SnapShots: Camera,
  Devices: Smartphone2,
  Providers: Bot,
  Tools: Plug,
  Threads: MessagesSquare,
  "Scheduled tasks": CalendarClock,
  Workflows: Workflow,
  Projects: PanelsTopLeft,
  "Source control & issues": GitBranch,
  Worktrees: FolderTree,
  Environments: Server,
  Maintenance: Wrench,
  Labs: FlaskConical,
  About: Info,
  Archive: Archive,
};
export type Page = keyof typeof sections;
/** Groups and order follow T3 Code. A hidden label is still the group's accessible name. */
export const groups: { label: string; hidden?: true; pages: Page[] }[] = [
  {
    label: "Preferences",
    hidden: true,
    pages: ["General", "Appearance", "Chat", "Diffs & pull requests", "Hotkeys", "SnapShots", "Devices"],
  },
  {
    label: "Agents",
    pages: ["Providers", "Tools", "Threads", "Scheduled tasks", "Workflows"],
  },
  { label: "Code", pages: ["Projects", "Source control & issues", "Worktrees"] },
  { label: "Connections", pages: ["Environments"] },
  { label: "More", hidden: true, pages: ["Maintenance", "Labs", "About", "Archive"] },
];
export const scoped = new Set<Page>([
  "Providers",
  "Tools",
  "Threads",
  "Projects",
  "Source control & issues",
  "Worktrees",
  "Hotkeys",
]);

/** What decides whether a row applies: the app it runs in and the settings being edited. */
export type Context = {
  desktop: boolean;
  mac: boolean;
  snapShots?: boolean;
  /** The window of the Windows app. */
  windows?: boolean;
  scope: Scope;
  preferences: Preferences;
};
type Base = {
  title: string;
  description: string;
  terms?: string;
  when?: (context: Context) => boolean;
};
type Of<T> = { [K in keyof Preferences]: Preferences[K] extends T ? K : never }[keyof Preferences];
export type FontKey = "interfaceFont" | "promptFont" | "codeFont" | "terminalFont";
export type TextKey =
  "addProjectFolder" | "worktreeFolder" | "branchPrefix" | "onePasswordAccount" | "browserSearchUrl";
export type ProseKey =
  | "titleInstructions"
  | "commitInstructions"
  | "pullInstructions"
  | "branchInstructions"
  | "guideInstructions";
export type Field = Base &
  (
    | { kind: "switch"; id: Of<boolean> }
    | { kind: "choice"; id: Of<string>; options: Record<string, string> }
    | { kind: "slider"; id: NumericKey; step: number; unit: string; zero?: string }
    | { kind: "number"; id: NumericKey; unit: string }
    | { kind: "text"; id: TextKey; placeholder: string }
    | { kind: "font"; id: FontKey; size: NumericKey; placeholder: string }
    | { kind: "entries"; id: "hiddenNavigationEntries" }
    | { kind: "snooze"; id: "snoozePresets" }
    | { kind: "rowLayout"; id: "sidebarRowLayout" }
    | { kind: "shell"; id: "terminalShell" }
    | { kind: "shells"; id: "terminalShells" }
    | { kind: "deviceMachines"; id: "deviceMachines" }
    | { kind: "model"; id: "defaultProvider" }
    | { kind: "textModel"; id: "textProvider" }
    | { kind: "guideModel"; id: "guideProvider" }
    | { kind: "prose"; id: ProseKey; placeholder: string }
    | { kind: "nesting"; id: "fileNestingPatterns" }
    | { kind: "globalKey"; id: "snapShotKey" | "snapShotRegionKey" }
  );
export type Section = {
  title: string;
  hideTitle?: true;
  fields: Field[];
  /** Rows behind the closed Advanced button at the bottom of the card. */
  advanced?: Field[];
};

const monospace = 'Consolas, "Cascadia Mono"';
const separate = ({ preferences }: Context) => preferences.separateFonts;
const captures = ({ snapShots, preferences }: Context) => !!snapShots && preferences.snapShots;
export const pages: Partial<Record<Page, Section[]>> = {
  Devices: [
    {
      title: "Devices",
      fields: [
        {
          kind: "switch",
          id: "devices",
          title: "Use devices",
          description:
            "See and control Android emulators and phones beside a thread. Turning this off stops the emulators and helper processes W Code started.",
          terms: "android ios simulator emulator phone adb",
        },
        {
          kind: "switch",
          id: "agentDevices",
          title: "Agents can use devices",
          description:
            "Agents can start, see and control devices as far as the thread's permission mode allows. It counts from the next message.",
          terms: "android ios simulator emulator phone adb",
          when: ({ preferences }) => preferences.devices,
        },
        {
          kind: "deviceMachines",
          id: "deviceMachines",
          title: "Devices on other machines",
          description:
            "Lists the emulators, simulators and phones of a Mac or Linux machine next to your own. W Code uses your SSH login, which has to work without a password prompt, and the tools that machine has.",
          terms: "ssh remote host mac mini android ios simulator emulator phone adb",
          when: ({ preferences }) => preferences.devices,
        },
      ],
    },
  ],
  SnapShots: [
    {
      title: "SnapShots",
      fields: [
        {
          kind: "switch",
          id: "snapShots",
          title: "Enable SnapShots",
          description:
            "Capture a window or a part of the screen with a shortcut from any app. The picture goes into your draft and leaves this computer only when you send the message.",
          terms: "screenshot capture screen window",
          when: ({ snapShots }) => !!snapShots,
        },
        {
          kind: "globalKey",
          id: "snapShotKey",
          title: "Capture window",
          description: "Capture the window you're using without switching apps.",
          terms: "screenshot shortcut hotkey",
          when: captures,
        },
        {
          kind: "globalKey",
          id: "snapShotRegionKey",
          title: "Capture part of the screen",
          description: "Drag a rectangle on the screen. Escape cancels.",
          terms: "screenshot region area shortcut hotkey",
          when: captures,
        },
        {
          kind: "switch",
          id: "snapShotText",
          title: "Include app text",
          description:
            "Include text and controls when the app makes them available. Password fields are left out. A part of the screen is only a picture.",
          terms: "accessibility",
          when: captures,
        },
        {
          kind: "choice",
          id: "snapShotSound",
          title: "Sound",
          description: "Choose the sound played when capture starts.",
          options: snapShotSounds,
          when: captures,
        },
        {
          kind: "switch",
          id: "snapShotFlash",
          title: "Flash",
          description: "Show a gentle cue on the captured window.",
          when: captures,
        },
      ],
    },
  ],
  General: [
    {
      title: "Notifications",
      fields: [
        {
          kind: "choice",
          id: "notificationMode",
          title: "Thread notifications",
          description:
            "System alerts when a thread finishes, fails or needs you while W Code is in the background. Applies to this device while W Code is open.",
          options: {
            off: "Off",
            notifications: "Notifications only",
            sound: "Sound only",
            "notifications-and-sound": "Notifications with sound",
          },
        },
        {
          kind: "switch",
          id: "alertsWhenNeeded",
          title: "Only when a thread needs you",
          description: "Approvals, questions and failures. Threads that finish stay quiet.",
          when: ({ preferences }) => preferences.notificationMode !== "off",
        },
        {
          kind: "switch",
          id: "soundInFront",
          title: "Sounds while you use W Code",
          description: "Play the sounds also while this app has focus.",
          when: ({ preferences }) => preferences.notificationMode.includes("sound"),
        },
        {
          kind: "switch",
          id: "notifications",
          title: "In-app notifications",
          description:
            "Show a toast when another thread finishes, fails or needs you while this app has focus.",
        },
      ],
    },
    {
      title: "Window",
      fields: [
        {
          kind: "switch",
          id: "closeToTray",
          title: "Keep running when the window closes",
          description:
            "Closing the window hides it, and agents and terminals keep working. Click the W Code icon in the notification area of the taskbar to open it again. Quit is in the File menu.",
          terms: "tray background minimize hide quit exit system icon",
          when: ({ windows }) => !!windows,
        },
      ],
    },
    {
      title: "Sidebar",
      fields: [
        {
          kind: "entries",
          id: "hiddenNavigationEntries",
          title: "Navigation entries",
          description:
            "Choose which links appear in the bars at the window's edges. The others always stay visible. Saved on this device.",
          terms: "pull requests issues usage links",
        },
        {
          kind: "switch",
          id: "projectGrouping",
          title: "Project grouping",
          description:
            "Show the folders of one repository as one project in the sidebar and its filter.",
        },
        {
          kind: "choice",
          id: "projectOrder",
          title: "Project order",
          description:
            "Order of projects in the sidebar, the project pickers and the command palette. In Manual, drag a project folder in the sidebar.",
          options: {
            updated_at: "Last user message",
            created_at: "Created at",
            manual: "Manual",
          },
        },
        {
          kind: "switch",
          id: "workingSection",
          title: "Working section",
          description:
            "Fold working and monitoring threads into a Working section. They return to the top of the inbox when they need you. Folder view keeps them in their project.",
        },
        {
          kind: "switch",
          id: "showActivity",
          title: "Activity graph",
          description: "Show daily message counts below the thread list.",
          terms: "heatmap calendar sidebar",
        },
        {
          kind: "rowLayout",
          id: "sidebarRowLayout",
          title: "Thread rows",
          description:
            "Choose what each thread shows in the sidebar, and where. Drag an item, or move it with the arrow keys. A line with nothing to show folds away.",
          terms: "branch terminals subagents issues pull request layout customize",
        },
        {
          kind: "choice",
          id: "startSidebar",
          title: "Thread sidebar",
          description:
            "Choose whether the sidebar opens at startup. Automatic follows the window width.",
          options: { auto: "Automatic", open: "Open", closed: "Closed" },
        },
      ],
    },
    browserSettings,
    {
      title: "Explorer",
      fields: [
        {
          kind: "switch",
          id: "fileNesting",
          title: "File nesting",
          description: "Fold related files under one file in the Explorer, in every project.",
          terms: "nest group explorer tree lock",
        },
        {
          kind: "nesting",
          id: "fileNestingPatterns",
          title: "Nesting patterns",
          description:
            "The files that fold under each parent file, separated by commas. Takes *, ${capture}, ${basename} and ${extname}, like VS Code.",
          terms: "nest group explorer tree glob",
          when: ({ preferences }) => preferences.fileNesting,
        },
      ],
    },
    {
      title: "Terminal",
      fields: [
        {
          kind: "shell",
          id: "terminalShell",
          title: "Default shell",
          description:
            "The shell of new terminals. Agent commands and project actions keep using their own.",
          terms: "powershell pwsh bash git wsl command prompt cmd profile",
        },
        {
          kind: "shells",
          id: "terminalShells",
          title: "Your shells",
          description:
            "Add any shell on this computer, with arguments. It joins the shells W Code found in the menu next to New Terminal.",
          terms: "custom executable arguments fish zsh nushell pwsh bash",
        },
      ],
    },
    {
      title: "Confirmations",
      fields: [
        {
          kind: "switch",
          id: "confirmUnpin",
          title: "Unpin confirmation",
          description: "Ask before unpinning a thread from the pinned section.",
        },
        {
          kind: "switch",
          id: "confirmArchive",
          title: "Archive confirmation",
          description: "Ask before moving a thread to the archive.",
        },
        {
          kind: "switch",
          id: "confirmDelete",
          title: "Delete confirmation",
          description: "Ask before deleting a thread and its history.",
        },
        {
          kind: "switch",
          id: "confirmTerminalClose",
          title: "Terminal close confirmation",
          description: "Ask before closing a terminal and stopping its process.",
        },
      ],
    },
    {
      title: "Display",
      fields: [
        {
          kind: "choice",
          id: "language",
          title: "Language",
          description: "Language of the interface. System language follows your browser or OS.",
          terms: "locale translation english deutsch español français",
          options: { system: "System language", ...languages },
        },
        {
          kind: "choice",
          id: "timeFormat",
          title: "Time format",
          description: "System default follows your browser or OS clock preference.",
          terms: "clock timestamp 12-hour 24-hour",
          options: { locale: "System default", "12-hour": "12-hour", "24-hour": "24-hour" },
        },
        {
          kind: "switch",
          id: "reducedMotion",
          title: "Reduce motion",
          description: "Disable transitions and animations in the workbench.",
        },
      ],
    },
    {
      title: "Secrets",
      fields: [
        {
          kind: "text",
          id: "onePasswordAccount",
          title: "1Password account",
          description:
            "Every field for a secret also takes a 1Password reference like op://vault/item/field, read with the 1Password CLI. With more than one account, enter the shorthand, sign-in address without https://, or ID that op account list shows.",
          terms: "secret password key token vault op reference",
          placeholder: "Default account",
        },
      ],
    },
  ],
  Appearance: [
    {
      title: "Interface",
      fields: [
        {
          kind: "slider",
          id: "contrast",
          title: "Contrast",
          description: "Adjust the contrast of colors and borders across the interface.",
          step: 5,
          unit: "%",
        },
        {
          kind: "slider",
          id: "glassOpacity",
          title: "Glass opacity",
          description: "Higher values make menus, dialogs, and the composer more solid.",
          terms: "transparency blur",
          step: 5,
          unit: "%",
        },
        {
          kind: "switch",
          id: "sharedPanelWidth",
          title: "Shared panel width",
          description:
            "Use one right panel width in every thread. When off, each thread keeps its own width.",
          terms: "side panel resize size",
        },
        {
          kind: "choice",
          id: "chatWidth",
          title: "Chat width",
          description: "Set how wide messages and the composer can grow on large screens.",
          options: { comfortable: "Comfortable (default)", wide: "Wide", full: "Full" },
        },
        {
          kind: "choice",
          id: "effortDisplay",
          title: "Effort display",
          description: "Show reasoning effort in the composer as its name, such as High, or as bars.",
          terms: "thinking graph level",
          options: { word: "Word (default)", bars: "Bars" },
        },
      ],
      advanced: [
        {
          kind: "slider",
          id: "panelAnimations",
          title: "Panel animations",
          description: "Set how fast panels open.",
          step: 25,
          unit: " ms",
          zero: "Off",
        },
        {
          kind: "switch",
          id: "composerContext",
          title: "Composer context",
          description: "Keep the checkout and branch below the composer after a thread starts.",
          terms: "worktree branch",
        },
      ],
    },
    {
      title: "Typography",
      fields: [
        {
          kind: "font",
          id: "interfaceFont",
          size: "chatFontSize",
          title: "Interface font",
          description: "Font for the app and size of messages in a thread.",
          terms: "typography family size system sans chat",
          placeholder: "Inter",
        },
        {
          kind: "font",
          id: "codeFont",
          size: "fontSize",
          title: "Monospace font",
          description: "Code blocks, diffs, the editor, and the terminal.",
          terms: "typography family size code",
          placeholder: monospace,
          when: (context) => !separate(context),
        },
        {
          kind: "font",
          id: "promptFont",
          size: "promptFontSize",
          title: "Prompt font",
          description: "Text you type in the composer.",
          terms: "typography family size input",
          placeholder: "Interface font",
          when: separate,
        },
        {
          kind: "font",
          id: "codeFont",
          size: "fontSize",
          title: "Code font",
          description: "Code blocks, diffs, and the editor.",
          terms: "typography family size monospace",
          placeholder: monospace,
          when: separate,
        },
        {
          kind: "font",
          id: "terminalFont",
          size: "terminalFontSize",
          title: "Terminal font",
          description: "Terminal output and input.",
          terms: "typography family size monospace",
          placeholder: monospace,
          when: separate,
        },
        {
          kind: "switch",
          id: "wordWrap",
          title: "Word wrap",
          description: "Wrap long lines in code blocks and the editor by default.",
          terms: "long lines file previews",
        },
      ],
      advanced: [
        {
          kind: "switch",
          id: "separateFonts",
          title: "Separate fonts",
          description:
            "Set the prompt, code, and terminal fonts separately instead of one monospace font.",
          terms: "typography individually",
        },
        {
          kind: "switch",
          id: "fontSmoothing",
          title: "Font smoothing",
          description: "Use thinner, grayscale text rendering.",
          terms: "typography anti aliasing macos",
          when: ({ mac }) => mac,
        },
      ],
    },
  ],
  Chat: [
    {
      title: "Composer",
      fields: [
        {
          kind: "switch",
          id: "richComposer",
          title: "Rich text composer",
          description: "Show formatted Markdown as you type.",
          terms: "markdown bold italic list code block format",
        },
        {
          kind: "choice",
          id: "sendShortcut",
          title: "Send shortcut",
          description: "Choose when Enter sends a prompt or inserts a new line.",
          options: {
            enter: "Enter",
            "mod-enter-multiline": "Ctrl+Enter for multiline prompts",
            "mod-enter": "Ctrl+Enter always",
          },
        },
        {
          kind: "choice",
          id: "followUpBehavior",
          title: "Follow-up behavior",
          description:
            "What a message sent while the agent works does. Steer sends it into the running turn, Queue holds it for the next one. Ctrl+Enter does the other for one message, or Ctrl+Shift+Enter where Ctrl+Enter sends. Codex reads nothing while it works, so its follow-ups always queue.",
          options: { steer: "Steer", queue: "Queue" },
          terms: "steering queued running turn interrupt",
        },
        {
          kind: "switch",
          id: "resizeImages",
          title: "Resize image attachments",
          description:
            "Scale attached images to at most 2000px on the longest edge. When off, images are sent at their original size.",
          terms: "scale compress screenshot",
        },
      ],
      advanced: [
        {
          kind: "switch",
          id: "skillsInSlashMenu",
          title: "Show skills in slash menu",
          description: "List skills next to commands when you type /. $ always lists them.",
        },
      ],
    },
    {
      title: "Files",
      fields: [
        {
          kind: "choice",
          id: "fileLinks",
          title: "Open file links in",
          description:
            "Where a click on a file in a reply shows it. Files the dialog cannot show open in the editor.",
          options: { dialog: "Dialog", editor: "Editor" },
          terms: "viewer preview link click path",
        },
      ],
    },
    {
      title: "Opening threads",
      fields: [
        {
          kind: "switch",
          id: "openAtLastMessage",
          title: "Open threads at your last message",
          description:
            "Show your last message at the top with the reply below it, instead of jumping to the end.",
        },
      ],
    },
    {
      title: "Activity",
      fields: [
        {
          kind: "choice",
          id: "toolCalls",
          title: "Tool calls in chat",
          description:
            "Hide the commands, edits, and searches agents run. Hide successful keeps failures. Zen shows only final answers. Approvals, questions, and errors always show.",
          options: {
            showAll: "Show all",
            hideSuccessful: "Hide successful",
            hideAll: "Hide all",
            zen: "Zen",
          },
        },
        {
          kind: "switch",
          id: "chatDiffs",
          title: "Show file diffs in chat",
          description:
            "Start edits and changed files with their diff open. The list of changed files switches this too.",
          terms: "edits changes inline",
        },
      ],
    },
    {
      title: "Screen reader",
      fields: [
        {
          kind: "choice",
          id: "announcements",
          title: "Screen reader announcements",
          description:
            "What a screen reader hears from the open thread: a turn starting, needing you, and ending. Status and messages adds what the agent writes before its last message. Everything adds each step.",
          terms: "accessibility nvda voiceover aria",
          options: {
            status: "Status",
            messages: "Status and messages",
            everything: "Everything",
          },
        },
        {
          kind: "switch",
          id: "announceTitle",
          title: "Screen reader window title",
          description:
            "Start the window title with the thread's status, like Needs approval, and its name.",
          terms: "accessibility",
        },
      ],
    },
  ],
  "Diffs & pull requests": [
    {
      title: "Diffs",
      fields: [
        {
          kind: "choice",
          id: "diffLayout",
          title: "Diff layout",
          description: "Choose how the diff panel shows both sides. Its toolbar changes this too.",
          options: { auto: "Automatic", stacked: "Stacked", split: "Split" },
        },
        {
          kind: "switch",
          id: "hideWhitespace",
          title: "Hide whitespace changes",
          description:
            "Ignore edits to whitespace at the start and end of lines in the diff of a file. Its toolbar changes this too.",
        },
        {
          kind: "choice",
          id: "diffFiles",
          title: "Default diff file state",
          description:
            "Choose whether files start expanded or collapsed when a diff or pull request lists them.",
          options: { expanded: "Expanded", collapsed: "Collapsed" },
        },
        {
          kind: "choice",
          id: "diffColors",
          title: "Diff colors",
          description: "Choose colors for additions and deletions.",
          terms: "color blind accessibility",
          options: { "red-green": "Red & green (default)", "orange-blue": "Blue & orange" },
        },
        {
          kind: "switch",
          id: "wrapDiff",
          title: "Word wrap in diffs",
          description: "Wrap long lines in both sides of a split diff by default.",
        },
      ],
    },
    {
      title: "Links",
      fields: [
        {
          kind: "choice",
          id: "browserLinkTarget",
          title: "Open links in",
          description: "Ctrl-click opens a link in the other one.",
          terms: "browser web url",
          options: { system: "Your default browser", app: "W Code" },
        },
      ],
    },
    {
      title: "Pull requests",
      fields: [
        {
          kind: "switch",
          id: "openPullsInApp",
          title: "Open pull requests in W Code",
          description:
            "Open GitHub pull request links from a thread on the Pull Requests page instead of your browser.",
        },
      ],
    },
  ],
  Threads: [
    {
      title: "New projects",
      fields: [
        {
          kind: "text",
          id: "addProjectFolder",
          title: "Add project starts in",
          description: "Leave empty to start in your home folder.",
          placeholder: "~/",
        },
      ],
    },
    {
      title: "New threads",
      fields: [
        {
          kind: "model",
          id: "defaultProvider",
          title: "Model",
          description:
            "Agent, model and reasoning effort for new threads. Last used follows the open thread.",
          terms: "default provider codex claude reasoning effort",
        },
        {
          kind: "choice",
          id: "defaultAccess",
          title: "Permissions",
          description: "Default permissions for new threads. Projects can override them.",
          options: permissionLabels,
        },
        {
          kind: "choice",
          id: "threadStart",
          title: "Workspace",
          description:
            "Where new threads work in projects with Git. A new worktree has a branch and folder of its own, so several threads can edit at once.",
          terms: "worktree checkout branch isolated",
          options: { checkout: "Current checkout", worktree: "New worktree" },
        },
        {
          kind: "switch",
          id: "reuseModel",
          title: "Reuse model and effort",
          description:
            "Keep the current model and effort when no defaults are set for the same provider.",
        },
        {
          kind: "switch",
          id: "reuseTabs",
          title: "Keep editor tabs",
          description: "Bring the current files into each new thread.",
        },
      ],
    },
    {
      title: "Snooze",
      fields: [
        {
          kind: "snooze",
          id: "snoozePresets",
          title: "Snooze options",
          description:
            "Choices in every snooze menu, listed soonest first. Weekdays mean the next one after today.",
          terms: "presets wake later remind",
        },
      ],
    },
    {
      title: "Auto-settle",
      fields: [
        {
          kind: "switch",
          id: "autoSettleMerged",
          title: "Auto-settle merged threads",
          description: "Settle a thread when its linked pull requests merge or close.",
          terms: "pull request",
        },
        {
          kind: "switch",
          id: "autoSettleInactive",
          title: "Auto-settle inactive threads",
          description: "Sidebar threads with no activity for a while settle automatically.",
        },
        {
          kind: "number",
          id: "autoSettleDays",
          title: "Days of inactivity",
          description: "How long a thread stays idle before it settles.",
          unit: "days",
          when: ({ preferences }) => preferences.autoSettleInactive,
        },
        {
          kind: "switch",
          id: "autoSettleKeepPulls",
          title: "Keep threads with a pull request",
          description: "Inactivity does not settle threads with an open pull request.",
          when: ({ preferences }) => preferences.autoSettleInactive,
        },
      ],
    },
    {
      title: "Text generation",
      fields: [
        {
          kind: "choice",
          id: "streaming",
          title: "Response streaming",
          description: "Choose how a reply appears while the agent writes it.",
          options: {
            live: "Show text as it arrives",
            paragraph: "Show finished paragraphs",
            turn: "Wait for the full response",
          },
        },
        {
          kind: "textModel",
          id: "textProvider",
          title: "Text generation model",
          description:
            "Writes thread titles, commit messages, pull request texts and suggested prompts, in one short call on your own account each time. Codex also sends your global AGENTS.md and keeps a few inert tools. Text generators from Providers can write everything but review guides.",
          terms: "provider codex claude small fast title commit message api openai anthropic openrouter",
        },
        {
          kind: "switch",
          id: "generateTitles",
          title: "Generate thread titles",
          description:
            "Write a title from the first message of a new thread. When off, the start of the message is the title.",
        },
        {
          kind: "switch",
          id: "suggestPrompts",
          title: "Suggest next prompt",
          description:
            "Show a predicted next message in the empty composer after a reply. Tab uses it. Each one is a call to the text generation model with the end of the conversation.",
          terms: "suggestion predict autocomplete follow-up",
        },
      ],
      advanced: [
        {
          kind: "prose",
          id: "titleInstructions",
          title: "Thread title instructions",
          description: "Added to the prompt for new and regenerated thread titles.",
          terms: "prompt custom",
          placeholder: "Keep titles to a few words. Lead with the main subject.",
        },
      ],
    },
  ],
  "Source control & issues": [
    {
      title: "Commits",
      fields: [
        {
          kind: "choice",
          id: "commitStyle",
          title: "Commit message style",
          description:
            "How generated commit messages are written. Repository conventions sends the subjects of your latest 20 commits as examples.",
          terms: "generate writing",
          options: {
            repository: "Repository conventions",
            conventional: "Conventional Commits",
            custom: "Custom instructions",
          },
        },
        {
          kind: "prose",
          id: "commitInstructions",
          title: "Commit message instructions",
          description: "Added to the prompt for generated commit messages.",
          terms: "prompt custom",
          placeholder: "Start with the area that changed. Explain why in the body.",
          when: ({ preferences }) => preferences.commitStyle === "custom",
        },
      ],
    },
    {
      title: "Pull requests",
      fields: [
        {
          kind: "prose",
          id: "pullInstructions",
          title: "Pull request instructions",
          description:
            "Added to the prompt for generated pull request titles and descriptions. A template of the repository is used on its own.",
          terms: "prompt custom generate text title description template",
          placeholder: "Start with the problem. Keep the description under ten lines.",
        },
        {
          kind: "guideModel",
          id: "guideProvider",
          title: "Review guide model",
          description:
            "Writes the guides of pull requests. A larger model than the one for titles and commit messages explains more, and costs more.",
          terms: "provider codex claude tour",
        },
        {
          kind: "prose",
          id: "guideInstructions",
          title: "Review guide instructions",
          description:
            "What guides should show first, dwell on or skip. Their format stays the same, and every changed file still gets a place.",
          terms: "prompt custom tour",
          placeholder: "Show interfaces before what implements them. Two sentences per summary.",
        },
      ],
    },
  ],
  Worktrees: [
    {
      title: "Creation",
      fields: [
        {
          kind: "text",
          id: "worktreeFolder",
          title: "Worktree location",
          description:
            "Folder where new worktrees are created, on any drive, such as D:\\worktrees or ~/worktrees. Existing worktrees stay where they are. Leave empty to use a folder next to the project.",
          placeholder: "Next to the project",
        },
        {
          kind: "switch",
          id: "worktreeFromRemote",
          title: "Start from remote",
          description:
            "Uses the latest commit of the base branch’s tracked remote branch, even if its name differs. Otherwise uses the same-named branch on origin. Uses your local branch if that remote branch is missing.",
          terms: "origin fetch upstream",
        },
      ],
      advanced: [
        {
          kind: "choice",
          id: "worktreeSubmodules",
          title: "Submodules",
          description: "How new worktrees populate git submodules.",
          options: { none: "Skip", "top-level": "Top level only", recursive: "Recursive" },
        },
      ],
    },
    {
      title: "Branches",
      fields: [
        {
          kind: "choice",
          id: "branchNaming",
          title: "Worktree branch naming",
          description:
            "How a model names new worktree branches from your first message. With a semantic prefix it picks one that fits the work, such as feat/ or fix/.",
          terms: "worktree branch name generate",
          options: {
            static: "Static prefix",
            semantic: "Semantic prefix",
            custom: "Custom instructions",
          },
        },
        {
          kind: "prose",
          id: "branchInstructions",
          title: "Branch naming instructions",
          description:
            "Added to the prompt for branch names. The model returns the complete name, without a prefix or suffix added.",
          terms: "worktree prompt custom",
          placeholder: "Use w/ followed by the issue ID and a short description.",
          when: ({ preferences }) => preferences.branchNaming === "custom",
        },
        {
          kind: "text",
          id: "branchPrefix",
          title: "Branch prefix",
          description:
            "Starts the name of each new worktree branch. For example, w or w/ begins with w/. Leave empty for no prefix.",
          terms: "worktree branch naming",
          placeholder: "No prefix",
          when: ({ preferences }) => preferences.branchNaming === "static",
        },
      ],
    },
    {
      title: "Cleanup",
      fields: [
        {
          kind: "switch",
          id: "worktreeCleanup",
          title: "Remove old worktrees automatically",
          description:
            "Checks once an hour for worktrees W Code made that a rule below picks. Only ones with nothing to lose are removed. Any uncommitted, untracked, ignored or unsaved file keeps a worktree, and branches always stay. Installed packages (node_modules) do not count. They are deleted from worktrees that stay, unless one was used in the last day.",
          terms: "delete storage disk",
        },
        {
          kind: "number",
          id: "worktreeCleanupDays",
          title: "Days without activity",
          description:
            "Removes a worktree no thread or file changed in for this long. Set to 0 to disable.",
          unit: "days",
          when: ({ preferences }) => preferences.worktreeCleanup,
        },
        {
          kind: "number",
          id: "worktreeCleanupSettledDays",
          title: "Days after settling",
          description:
            "Removes a worktree once all its threads have been settled for this long. Set to 0 to disable.",
          unit: "days",
          when: ({ preferences }) => preferences.worktreeCleanup,
        },
        {
          kind: "switch",
          id: "worktreeCleanupMerged",
          title: "After its pull request merges",
          description: "Removes a worktree once the pull requests linked to its threads are merged.",
          when: ({ preferences }) => preferences.worktreeCleanup,
        },
      ],
    },
  ],
};
export const healthCheck: Field = {
  kind: "number",
  id: "providerCheckSeconds",
  title: "Health check interval",
  description: "Refresh provider status in the background. Set to 0 to disable.",
  unit: "seconds",
};
export const compactIdle: Field = {
  kind: "switch",
  id: "compactIdleThreads",
  title: "Compact idle threads",
  description:
    "Offer to compact a long Claude thread before your next message once Claude’s cache of it has expired. Reading it all again would cost more of your usage.",
  terms: "context tokens cache compaction summary",
};
export const background: Field[] = [
  {
    kind: "switch",
    id: "keepAwake",
    title: "Keep awake while agents work",
    description:
      "Stop the computer from going to sleep while agents are working, and let it sleep once they finish. Closing a laptop lid still puts it to sleep.",
    terms: "sleep power caffeine",
  },
  {
    kind: "switch",
    id: "continueAfterRestart",
    title: "Continue threads after restarts",
    description:
      "Automatically resume interrupted threads after an update, crash or restart. A thread that waited for your approval or answer stays stopped.",
    terms: "resume interrupted crash update",
  },
  {
    kind: "switch",
    id: "resumeAfterLimits",
    title: "Resume after usage limits",
    description:
      "Automatically resume threads when their usage limits reset, while W Code is open. You can cancel auto-resume in each thread.",
    terms: "rate limit quota reset",
  },
  {
    kind: "switch",
    id: "snoozeAfterLimits",
    title: "Snooze until limits reset",
    description:
      "Move threads that reach a usage limit to Snoozed until it resets. You can wake each thread earlier.",
    terms: "rate limit quota usage wake",
  },
  {
    kind: "number",
    id: "gitFetchSeconds",
    title: "Git fetch interval",
    description:
      "Fetch the current branch’s remote in the background to keep ahead and behind counts fresh. Set to 0 to disable.",
    unit: "seconds",
  },
  {
    kind: "switch",
    id: "outsideUsage",
    title: "Usage outside W Code",
    description:
      "Count sessions you run in a terminal or another app on the Usage page: Claude Code, Codex, Antigravity, OpenCode, Grok Build and Pi. Their logs are only read, and only on this computer.",
    terms: "tokens cost sessions logs terminal",
  },
];
export const autoUpdate: Field = {
  kind: "switch",
  id: "autoUpdate",
  title: "Download updates automatically",
  description:
    "Look for a new version every hour and download it in the background. It is installed when you restart W Code, never while an agent works.",
  terms: "upgrade release version",
};
export const folderRows: Field = {
  kind: "switch",
  id: "twoLineFolderRows",
  title: "Two-line folder rows",
  description: "Show folder threads on two lines: the title, then its project details.",
};

export const allFields: Field[] = [
  ...Object.values(pages).flatMap((page) =>
    page.flatMap(({ fields, advanced = [] }) => [...fields, ...advanced]),
  ),
  healthCheck,
  compactIdle,
  ...background,
  autoUpdate,
  folderRows,
];

/** Whether a row belongs on the page for the current app and scope. */
export function applies(field: Field, context: Context) {
  return (context.scope === "device" || projectKeys.has(field.id)) && (field.when?.(context) ?? true);
}

export type Result = {
  page: Page;
  id: string;
  title: string;
  /** Texts of the row that a search finds in English and in the chosen language. */
  texts?: string[];
  terms?: string;
  when?: Base["when"];
};
const result = (page: Page, group: string, field: Field): Result => ({
  page,
  id: field.id,
  title: field.title,
  when: field.when,
  texts: [group, field.description, ...("options" in field ? Object.values(field.options) : [])],
  terms: field.terms,
});
export const searchItems: Result[] = [
  ...Object.entries(pages).flatMap(([page, groups]) =>
    groups.flatMap(({ title, fields, advanced = [] }) =>
      [...fields, ...advanced].map((field) => result(page as Page, title, field)),
    ),
  ),
  result("Providers", "Advanced", healthCheck),
  result("Providers", "Advanced", compactIdle),
  ...background.map((field) => result("Maintenance", "Background activity", field)),
  result("Labs", "Labs", folderRows),
  { page: "Appearance", id: "mode", title: "Color scheme", terms: "system light dark" },
  {
    page: "Appearance",
    id: "darkTheme",
    title: "Themes",
    terms: "color palette midnight dark light create edit import export vs code",
  },
  {
    page: "Providers",
    id: "codexModel",
    title: "Codex",
    terms: "openai model CLI default custom hidden",
  },
  {
    page: "Providers",
    id: "claudeModel",
    title: "Claude Code",
    terms: "anthropic model CLI default custom hidden",
  },
  {
    page: "Providers",
    id: "account-add",
    title: "Accounts",
    terms:
      "add second account sign in binary path program environment variables launch arguments acp agent opencode registry find install",
  },
  { page: "Providers", id: "account-antigravity", title: "Antigravity", terms: "google gemini agy cli" },
  { page: "Providers", id: "account-kiro", title: "Kiro", terms: "aws kiro-cli" },
  { page: "Providers", id: "account-fx", title: "fx", terms: "agent cli" },
  { page: "Providers", id: "account-opencode", title: "OpenCode", terms: "agent cli zen" },
  { page: "Providers", id: "account-grok", title: "Grok Build", terms: "xai agent cli" },
  {
    page: "Providers",
    id: "quota-add",
    title: "Quota sources",
    terms: "usage limits hub cliproxyapi http endpoint management key token accounts",
  },
  {
    page: "Providers",
    id: "text-api-add",
    title: "Text generators",
    terms: "api key openai anthropic openrouter ollama lm studio custom model title commit message",
  },
  {
    page: "Tools",
    id: "mcp-add",
    title: "MCP servers",
    terms:
      "add tools model context protocol stdio http command url header secret permissions approval always allow ask again sign in oauth import",
  },
  {
    page: "Tools",
    id: "skill-add",
    title: "Skills",
    terms: "add new write edit instructions import global claude codex SKILL.md markdown",
  },
  ...commandIds.map((id) => ({
    page: "Hotkeys" as const,
    id: "key-" + id,
    title: commands[id].title,
    terms: "keyboard keybindings shortcuts " + commands[id].rules.map(({ key }) => key).join(" "),
  })),
  {
    page: "Projects",
    id: "project",
    title: "Projects",
    terms: "add open folder workspace name icon favicon pin archive restore remove",
  },
  {
    page: "Source control & issues",
    id: "git",
    title: "Git",
    terms: "version control installed rescan",
  },
  {
    page: "Source control & issues",
    id: "github",
    title: "GitHub",
    terms: "gh CLI account sign in issues pull requests rescan enterprise server accounts switch",
  },
  ...serviceIds.map((id) => ({
    page: "Source control & issues" as const,
    id: "forge-" + id,
    title: services[id].name,
    terms: "account sign in token issues " + services[id].offers,
  })),
  {
    page: "Source control & issues",
    id: "cursor-origin",
    title: "Cursor Origin",
    terms: "origin CLI account sign in pull requests rescan",
  },
  { page: "Environments", id: "local", title: "Local environment", terms: "machine providers" },
  { page: "Maintenance", id: "diagnostics", title: "Diagnostics", terms: "status refresh CLI" },
  {
    page: "Maintenance",
    id: "storage",
    title: "Storage",
    terms: "disk space size clean up clear delete compact database log temporary files secrets",
  },
  {
    page: "Maintenance",
    id: "report",
    title: "Diagnostics report",
    terms: "report a problem logs events errors copy save export",
  },
  {
    page: "Maintenance",
    id: "resources",
    title: "Memory and CPU",
    terms: "resource history usage over time ram processor load chart",
  },
  {
    page: "Maintenance",
    id: "processes",
    title: "Processes",
    terms: "stop end kill process task manager cpu memory pid",
  },
  {
    page: "Labs",
    id: "folders",
    title: "Boring sidebar",
    terms: "group threads into project folders",
  },
  { page: "About", id: "about", title: "Version", terms: "about W Code" },
  { page: "About", id: "update", title: "Updates", terms: "upgrade new version release restart" },
  { page: "About", id: "setup", title: "Welcome page", terms: "setup first run agents sign in" },
  { page: "About", id: "licenses", title: "Open source licenses", terms: "legal notices" },
  { page: "Archive", id: "archive", title: "Archived threads", terms: "restore delete" },
  {
    page: "Scheduled tasks",
    id: "tasks",
    title: "Scheduled tasks",
    terms: "schedule timer recurring automation prompt daily weekly interval run now webhook url",
  },
  {
    page: "Scheduled tasks",
    id: "tasks-pause",
    title: "Pause all scheduled tasks",
    terms: "stop schedule automation",
  },
  {
    page: "Workflows",
    id: "workflows",
    title: "Workflows",
    terms: "workflow steps agents chain pipeline automation run stop result history",
  },
  {
    page: "General",
    id: "frontend",
    title: "Custom frontend",
    terms:
      "desktop development server url hot reload index.html build folder fork replace restore bundled",
    when: ({ desktop }) => desktop,
  },
  {
    page: "General",
    id: "frontend-window",
    title: "Separate frontend window",
    terms: "desktop index.html custom",
    when: ({ desktop }) => desktop,
  },
];
export function searchSettings(query: string, context: Omit<Context, "scope">) {
  const words = lower(query.trim().normalize("NFC")).split(/\s+/);
  return searchItems
    .filter((item) => {
      const texts = [item.title, item.page, ...(item.texts ?? [])];
      const text = lower([...texts, ...texts.map(numbered), item.terms].join(" "));
      return (
        words.every((word) => text.includes(word)) &&
        (item.when?.({ ...context, scope: "device" }) ?? true)
      );
    })
    .sort(
      (a, b) =>
        Number(lower(numbered(b.title)).startsWith(words[0])) -
        Number(lower(numbered(a.title)).startsWith(words[0])),
    );
}
