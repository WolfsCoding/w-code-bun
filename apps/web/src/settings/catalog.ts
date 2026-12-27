import {
  Archive,
  Bot,
  CalendarClock,
  Camera,
  FileDiff,
  FlaskConical,
  FolderTree,
  GitBranch,
  Globe,
  Info,
  Keyboard,
  MessageSquareText,
  MessagesSquare,
  Palette,
  PanelsTopLeft,
  Plug,
  Server,
  Settings2,
  ShieldCheck,
  Smartphone2,
  Workflow,
  Wrench,
} from "@w-code/icons";
import { serviceIds, services } from "@w-code/forges/services";
import { projectKeys, type NumericKey, type Preferences, type Scope } from "@w-code/preferences";
import { commandIds, commands } from "@w-code/preferences/keymap";
import { snapShotSounds } from "@w-code/snapshots";
import { languages } from "@w-code/preferences/languages";
import { labs } from "./labsFields";
import { browserSettings } from "../browser/settings";
import { permissionLabels } from "../chat/permissions";
import { numbered } from "../i18n";
import { lower } from "../palette/match";

export const sections = {
  General: Settings2,
  Appearance: Palette,
  Chat: MessageSquareText,
  "Diffs & pull requests": FileDiff,
  Keybindings: Keyboard,
  SnapShots: Camera,
  Providers: Bot,
  Tools: Plug,
  Threads: MessagesSquare,
  Browser: Globe,
  Devices: Smartphone2,
  "Scheduled tasks": CalendarClock,
  Workflows: Workflow,
  Projects: PanelsTopLeft,
  "Source control & issues": GitBranch,
  Worktrees: FolderTree,
  Environments: Server,
  "Sharing & access": ShieldCheck,
  Maintenance: Wrench,
  Diagnostics: Wrench,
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
    pages: ["General", "Appearance", "Chat", "Diffs & pull requests", "Keybindings", "SnapShots"],
  },
  {
    label: "Agents",
    pages: ["Providers", "Tools", "Threads", "Browser", "Devices", "Scheduled tasks", "Workflows"],
  },
  { label: "Code", pages: ["Projects", "Source control & issues", "Worktrees"] },
  { label: "Connections", pages: ["Environments", "Sharing & access"] },
  { label: "More", hidden: true, pages: ["Maintenance", "Labs", "About", "Archive"] },
];
export const scoped = new Set<Page>([
  "Devices",
  "Scheduled tasks",
  "Archive",
  "Browser",
  "Providers",
  "Tools",
  "Threads",
  "Projects",
  "Source control & issues",
  "Worktrees",
  "Keybindings",
]);

/** What decides whether a row applies: the app it runs in and the settings being edited. */
export type Context = {
  updates?: boolean;
  cliCommand?: boolean;
  paired?: boolean;
  desktop: boolean;
  mac: boolean;
  popouts?: boolean;
  fastCheckout?: boolean;
  snapShots?: boolean;
  /** The window of the Windows app. */
  windows?: boolean;
  scope: Scope;
  preferences: Preferences;
  mixedWorktreeMode?: boolean;
  mixedBranchNaming?: boolean;
};
type Base = {
  title: string;
  resetLabel?: string;
  descriptions?: Record<string, string>;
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
    | { kind: "numericChoice"; id: "browserZoom" | "browserRecordingFrameRate"; options: Record<string, string> }
    | { kind: "viewport"; id: "browserSize" }
    | { kind: "browserProfiles"; id: "browserDefaultProfile" }
    | { kind: "slider"; id: NumericKey; step: number; unit: string; zero?: string }
    | { kind: "number"; id: NumericKey; unit: string; step?: number }
    | { kind: "text"; id: TextKey; placeholder: string }
    | { kind: "font"; id: FontKey; size: NumericKey; placeholder: string }
    | { kind: "entries"; id: "hiddenNavigationEntries" }
    | { kind: "snooze"; id: "snoozePresets" }
    | { kind:"details"; id:"threadDetails" }
    | { kind: "rowLayout"; id: "sidebarRowLayout" }
    | { kind: "shell"; id: "terminalShell" }
    | { kind: "shells"; id: "terminalShells" }

    | { kind: "model"; id: "defaultProvider" | "fallbackModel" }
    | { kind: "textModel"; id: "textProvider" }
    | { kind: "guideModel"; id: "guideProvider" }
    | { kind: "writerModel"; id: "sourceControlModel" }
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

const monospace = "Consolas";
const separate = ({ preferences }: Context) => preferences.separateFonts;
const captures = ({ snapShots, preferences }: Context) => !!snapShots && preferences.snapShots;
const showRules = ({ scope, preferences, mixedWorktreeMode }: Context) =>
  scope === "device" || (!mixedWorktreeMode && preferences.worktreeCleanup === "custom");
export const pages: Partial<Record<Page, Section[]>> = {
  Browser: browserSettings,
  Devices: [
    {
      title: "Devices",
      fields: [
        {
          kind: "switch",
          id: "devices",
          title: "Use devices",
          description: "Open simulators and emulators in the Device panel. Hub:",
          terms: "device hub simulator emulator ios android install start version phone adb",
        },
        {
          kind: "switch",
          id: "agentDevices",
          title: "Agents can use devices",
          description: "New agent sessions can open and drive these devices. agent-device:",
          terms: "allow simulator emulator ios android drive tools sessions",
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
            "System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while W Code is open.",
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
          description: "Approvals, questions and failures. Finished turns stay quiet.",
        },
        {
          kind: "switch",
          id: "notifications",
          title: "In-app notifications",
          description:
            "Show a toast when another thread finishes, fails, or needs input or approval while this app has focus.",
        },
        {
          kind: "switch",
          id: "hostRequestNotificationsEnabled",
          title: "W Connect join requests",
          description:
            "Show a notification when a machine asks to join. Dismissing or rejecting a request silences new notifications for 24 hours.",
          terms: "add machine desktop",
          when: ({ desktop }) => desktop,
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
            "Choose which links appear in the sidebar. Settings always stays visible. Saved on this device.",
          terms: "pull requests issues usage links",
        },
        {
          kind: "switch",
          id: "projectGrouping",
          title: "Project grouping",
          description: "Combine matching repositories across environments.",
        },
        {
          kind: "choice",
          id: "projectOrder",
          title: "Project order",
          description: "Order of projects in the sidebar project picker and command palette.",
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
            "Fold working and monitoring threads into a Working section. They return to the top of the inbox when they need you. The boring sidebar in Labs has no Working section.",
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
          description:
            "Require a second click on the inline archive action before a thread is archived.",
        },
        {
          kind: "switch",
          id: "confirmDelete",
          title: "Delete confirmation",
          description: "Ask before deleting a thread and its chat history.",
        },
        {
          kind: "switch",
          id: "confirmTerminalClose",
          title: "Terminal close confirmation",
          description: "Ask before closing terminals and stopping their running processes.",
        },
        {
          kind: "choice",
          id: "confirmQuit",
          title: "Quit shortcut",
          description: "Hold mode also quits on two quick presses.",
          terms: "confirmation desktop exit ctrl cmd q twice",
          options: { direct: "Direct", hold: "Hold", "double-click": "Double press" },
          when: ({ desktop }) => desktop,
        },
      ],
    },
    {
      title: "Display",
      fields: [
        {
          kind: "switch",
          id: "usageLimitsShowUsed",
          title: "Show usage consumed",
          description:
            "Fill usage limit bars from 0% to 100% used instead of draining the remaining allowance.",
          terms: "quota percent direction",
        },
        {
          kind: "choice",
          id: "language",
          title: "Language",
          description: "System default follows your browser or OS language.",
          terms: "locale translation english deutsch español français",
          options: { system: "System default", ...languages },
        },
        {
          kind: "choice",
          id: "timeFormat",
          title: "Time format",
          description: "System default follows your browser or OS clock preference.",
          terms: "clock timestamp 12-hour 24-hour",
          options: { locale: "System default", "12-hour": "12-hour", "24-hour": "24-hour" },
        },
      ],
    },
    {
      title: "Privacy & telemetry",
      fields: [
        {
          kind: "choice",
          id: "telemetryTier",
          title: "Telemetry",
          description: "Sends no usage data, error reports or diagnostics.",
          terms: "privacy analytics tracking opt out crash reports",
          options: { off: "Off", minimal: "Minimal", full: "Full" },
        },
      ],
    },
  ],
  Diagnostics: [
    {
      title: "Notifications",
      fields: [
        {
          kind: "switch",
          id: "soundInFront",
          title: "Sounds while you use W Code",
          description: "Play the sounds also while this app has focus.",
          when: ({ preferences }) => preferences.notificationMode.includes("sound"),
        },
      ],
    },
  ],
  Tools: [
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
          id: "htmlPreviewWidth",
          title: "HTML preview width",
          description: "Let HTML previews in a chat grow wider than its messages, which stay centered.",
          terms: "inline page render chart dashboard artifact",
          options: { chat: "Match chat (default)", wide: "Wide", full: "Full" },
        },
        {
          kind: "details",
          id: "threadDetails",
          title: "Thread details",
          description:
            "Choose what the thread details card shows. On the card, right-click for this list or drag an item to move it.",
          terms: "usage limits context window machine load branch git actions servers",
        },
        {
          kind: "rowLayout",
          id: "sidebarRowLayout",
          title: "Sidebar thread rows",
          description: "Choose what sidebar thread cards show, and where.",
          terms: "branch terminals subagents issues pull request layout customize",
        },
        {
          kind: "choice",
          id: "effortDisplay",
          title: "Effort display",
          description: "Show reasoning effort in the composer as its name, such as High, or as bars.",
          terms: "thinking graph level",
          options: { word: "Word (default)", bars: "Bars" },
        },
        {
          kind: "switch",
          id: "mathRenderingEnabled",
          title: "Render math",
          description:
            "Typeset LaTeX math, such as $x^2$ or \\[x^2\\], in messages and Markdown previews. The composer keeps TeX source editable.",
          terms: "katex equations formulas",
        },
      ],
      advanced: [
        {
          kind: "slider",
          id: "panelAnimations",
          title: "Panel animations",
          description: "Set how fast panels open and close.",
          step: 25,
          unit: " ms",
        },
        {
          kind: "choice",
          id: "environmentIdentificationMode",
          title: "Environment identification",
          description: "Show Dev or Nightly artwork in the sidebar header.",
          terms: "version pill",
          options: {
            artwork: "None",
            "nightly-artwork": "Nightly artwork",
            "dev-artwork": "Dev artwork",
          },
        },
        {
          kind: "switch",
          id: "composerContext",
          title: "Composer context",
          description: "Keep branch and worktree controls below the composer after a thread starts.",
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
          description: "Everything outside code blocks and the terminal.",
          terms: "typography family size system sans chat",
          placeholder: "Inter",
        },
        {
          kind: "font",
          id: "codeFont",
          size: "fontSize",
          title: "Monospace font",
          description: "Code blocks, diffs, file previews, and the terminal.",
          terms: "typography family size code",
          placeholder: monospace,
          when: (context) => !separate(context),
        },
        {
          kind: "font",
          id: "promptFont",
          size: "promptFontSize",
          title: "Prompt font",
          description: "Only the box you write prompts in. Mono works well here.",
          terms: "typography family size input",
          placeholder: "Interface font",
          when: separate,
        },
        {
          kind: "font",
          id: "codeFont",
          size: "fontSize",
          title: "Code font",
          description: "Code blocks, diffs, and file previews.",
          terms: "typography family size monospace",
          placeholder: monospace,
          when: separate,
        },
        {
          kind: "font",
          id: "terminalFont",
          size: "terminalFontSize",
          title: "Terminal font",
          description: "Terminal output, independent from code blocks and diffs.",
          terms: "typography family size monospace",
          placeholder: monospace,
          when: separate,
        },
        {
          kind: "switch",
          id: "wordWrap",
          title: "Word wrap",
          description: "Wrap long lines in code blocks, diffs, and file previews by default.",
          terms: "long lines editor file previews",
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
    {
      title: "W Code",
      fields: [
        {
          kind: "switch",
          id: "reducedMotion",
          title: "Reduce motion",
          description: "Disable transitions and animations in the workbench.",
        },
        {
          kind: "switch",
          id: "wrapDiff",
          title: "Word wrap in diffs",
          description: "Wrap long lines in both sides of a split diff by default.",
        },
        {
          kind: "switch",
          id: "chatDiffs",
          title: "Show file diffs in chat",
          description:
            "Start edits and changed files with their diff open. The list of changed files switches this too.",
          terms: "edits changes inline",
        },
        {
          kind: "switch",
          id: "showActivity",
          title: "Activity graph",
          description: "Show daily message counts below the thread list.",
          terms: "heatmap calendar sidebar",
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
  ],
  // Matches T3 Code’s ChatSettingsPanel. See licenses/t3code.txt.
  Chat: [
    {
      title: "Composer",
      fields: [
        {
          kind: "switch",
          id: "richComposer",
          resetLabel: "Reset rich text composer to default",
          title: "Rich text composer",
          description: "Show formatted Markdown as you type.",
          terms: "markdown bold italic list code block format",
        },
        {
          kind: "choice",
          id: "sendShortcut",
          resetLabel: "Reset send shortcut to default",
          title: "Send shortcut",
          description: "Choose when Enter sends a prompt or inserts a new line",
          terms: "return command ctrl multiline composer",
          options: {
            enter: "Enter",
            "mod-enter-multiline": "{modifier} + Enter for multiline prompts",
            "mod-enter": "{modifier} + Enter always",
          },
        },
        {
          kind: "switch",
          id: "resizeImages",
          resetLabel: "Reset image attachment resizing to default",
          title: "Resize image attachments",
          description:
            "Scale attached images to at most 2000px on the longest edge. Turn off to keep original dimensions up to 10 MB; some providers reject oversized images in long threads. Saved on this device.",
          terms: "downscale scale compress screenshot full resolution photo upload composer",
        },
      ],
      advanced: [
        {
          kind: "switch",
          id: "skillsInSlashMenu",
          resetLabel: "Reset skills in slash menu to default",
          title: "Show skills in slash menu",
          description:
            "Also include skills in the / command menu. Skills always appear when you type $.",
        },
      ],
    },
    {
      title: "Follow-ups",
      fields: [
        {
          kind: "choice",
          id: "followUpBehavior",
          resetLabel: "Reset follow-up behavior to default",
          title: "Follow-up behavior",
          description:
            "Queue follow-ups while the agent runs or steer the current run. Press {modifier} + Enter to do the opposite for one message.",
          descriptions: {
            "mod-enter":
              "Queue follow-ups while the agent runs or steer the current run. Press {modifier} + Shift + Enter to do the opposite for one message.",
            "mod-enter-multiline":
              "Queue follow-ups while the agent runs or steer the current run. Press {modifier} + Enter for single-line prompts or {modifier} + Shift + Enter for multiline prompts to do the opposite for one message.",
          },
          options: { queue: "Queue", steer: "Steer" },
          terms: "steering queued running turn interrupt send default composer",
        },
      ],
    },
    {
      title: "Subagents and side chats",
      fields: [
        {
          kind: "choice",
          id: "sideThreadOpenTarget",
          resetLabel: "Reset where subagents and side chats open to default",
          title: "Open subagents and side chats in",
          description:
            "Where a click opens a subagent, a side chat, or a thread on a linked environment. {modifier}-click or middle-click opens it in the main view instead.",
          descriptions: {
            main: "Where a click opens a subagent, a side chat, or a thread on a linked environment. {modifier}-click or middle-click opens it in the side panel instead.",
          },
          options: { panel: "Side panel", main: "Main view" },
          terms: "linked thread right panel command ctrl middle click",
        },
      ],
    },
    {
      title: "File links",
      fields: [
        {
          kind: "choice",
          id: "fileLinks",
          resetLabel: "Reset where file links open to default",
          title: "Open file links in",
          description:
            "Where a click on a file in the chat opens it. The dialog leaves the side panel as it is.",
          options: { dialog: "Dialog", editor: "Side panel" },
          terms: "viewer preview link click path chip popup modal editor right panel",
        },
      ],
    },
    {
      title: "Opening threads",
      fields: [
        {
          kind: "switch",
          id: "openAtLastMessage",
          resetLabel: "Reset open threads at your last message to default",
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
          resetLabel: "Reset tool calls in chat to default",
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
      ],
    },
    {
      title: "Screen reader",
      fields: [
        {
          kind: "choice",
          id: "announcements",
          resetLabel: "Reset screen reader announcements to default",
          title: "Screen reader announcements",
          description:
            "What a screen reader hears from the open thread: a turn starting, needing you, and ending. Status and messages adds what the agent writes before its last message. Everything adds each step.",
          terms:
            "accessibility a11y nvda jaws voiceover orca narrator speech read aloud activity steps aria",
          options: {
            status: "Status only",
            messages: "Status and messages",
            everything: "Everything",
          },
        },
        {
          kind: "switch",
          id: "announceTitle",
          resetLabel: "Reset screen reader window title to default",
          title: "Screen reader window title",
          description:
            "Start the window title with the thread's status, like Needs approval, and its name, so screen readers read them first when you switch apps. Taskbars, shared screens, and time trackers see it too.",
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
          resetLabel: "Reset diff layout to default",
          title: "Diff layout",
          description:
            "Show diffs stacked or side by side. The toggle in the diff toolbar changes this too.",
          terms: "stacked split side by side unified inline view",
          options: { stacked: "Stacked", split: "Split" },
        },
        {
          kind: "switch",
          id: "hideWhitespace",
          resetLabel: "Reset diff whitespace changes to default",
          title: "Hide whitespace changes",
          description: "Set whether the diff panel ignores whitespace-only edits by default.",
          terms: "diff ignore spaces edits default",
        },
        {
          kind: "choice",
          id: "diffFiles",
          resetLabel: "Reset default diff file state to default",
          title: "Default diff file state",
          description:
            "Start with files expanded or collapsed when opening diffs or a pull request's Code tab.",
          terms: "collapsed expanded collapse expand files pull request pr code tab",
          options: { expanded: "Expanded", collapsed: "Collapsed" },
        },
        {
          kind: "choice",
          id: "diffColors",
          resetLabel: "Reset diff colors to default",
          title: "Diff colors",
          description: "Choose colors for additions and deletions, including change counts.",
          terms:
            "red green blue orange additions deletions changes counts palette colorblind color blind accessibility",
          options: { "red-green": "Red & green (default)", "orange-blue": "Blue & orange" },
        },
      ],
    },
    {
      title: "Pull requests",
      fields: [
        {
          kind: "switch",
          id: "proactivePanels",
          resetLabel: "Reset proactive panels to default",
          title: "Open subagents, pull requests, and changes panels proactively",
          description:
            "Open active subagents and linked pull requests first. Otherwise, open Changes for edits to at least 3 files or 50 lines.",
          terms:
            "proactive automatically open subagents agents diff pull request pr right panel agent completion",
        },
        {
          kind: "switch",
          id: "openPullsInApp",
          resetLabel: "Reset open pull requests in W Code to default",
          title: "Open pull requests in W Code",
          description:
            "Clicking a pull request link opens it in W Code. Turn off to open pull request links like any other link, on your git host.",
          terms: "pr commit links github gitlab browser external click default pull request view panel",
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
          description: 'Leave empty to use "~/" when the Add Project browser opens.',
          placeholder: "~/",
        },
        {
          kind: "switch",
          id: "ghqCloneLayout",
          title: "Clone into host folders",
          description: "Clones go to github.com/owner/repo under the folder above, like ghq.",
          terms: "git repository path destination",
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
          description: "Default model for new threads. Projects can override it.",
          terms: "default provider codex claude reasoning effort",
        },
        {
          kind: "model",
          id: "fallbackModel",
          title: "Fallback model",
          description: "Used for new threads when the default model's provider is out of usage.",
          terms: "backup quota limits provider",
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
          description: "Where new threads start. Projects and their w.json can override it.",
          terms: "worktree checkout branch isolated",
          options: { checkout: "Current checkout", worktree: "New worktree" },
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
      title: "Usage limits",
      fields: [
        {
          kind: "switch",
          id: "resumeAfterLimits",
          title: "Resume after usage limits",
          description:
            "Automatically resume threads when their usage limits reset. You can cancel auto-resume in each thread.",
          terms: "rate limit quota reset",
        },
        {
          kind: "switch",
          id: "snoozeAfterLimits",
          title: "Snooze until limits reset",
          description:
            "Snooze threads until their usage limits reset. Enable auto-resume to continue the agent after the reset.",
          terms: "rate limit quota usage wake",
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
          description:
            "Settle a thread when its pull request merges. Closed pull requests still settle automatically.",
          terms: "pull request",
        },
        {
          kind: "switch",
          id: "autoSettleInactive",
          title: "Auto-settle inactive threads",
          description: "Sidebar threads with no activity for this long settle automatically.",
        },
        {
          kind: "number",
          id: "autoSettleDays",
          title: "Days of inactivity before auto-settle",
          description: "Any new activity un-settles a thread automatically.",
          unit: "days",
          when: ({ preferences }) => preferences.autoSettleInactive,
        },
        {
          kind: "switch",
          id: "autoSettleKeepPulls",
          title: "Keep threads with a PR",
          description:
            "Inactivity does not settle threads with a pull request. Merge and close still do.",
          when: ({ preferences }) => preferences.autoSettleInactive,
        },
      ],
    },
    {
      title: "Text generation",
      fields: [
        {
          kind: "textModel",
          id: "textProvider",
          title: "Text generation model",
          description:
            "For thread titles and other generated text. Source control has its own setting. Text generators from Providers also appear here.",
          terms: "provider codex claude small fast title commit message api openai anthropic openrouter",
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
          description: "Appended to the prompt for new and regenerated thread titles.",
          terms: "prompt custom",
          placeholder: "Keep titles to a few words. Lead with the main subject.",
        },
        {
          kind: "choice",
          id: "streaming",
          title: "Response streaming",
          description: "Each paragraph or code block appears as soon as it is complete.",
          options: {
            turn: "Wait for the full response",
            paragraph: "Show finished paragraphs",
          },
        },
      ],
    },
  ],
  "Source control & issues": [
    {
      title: "Repositories",
      fields: [
        {
          kind: "switch",
          id: "defaultAutoPull",
          title: "Automatically pull",
          description:
            "Keeps the default branch current when the checkout has no local changes or commits. Projects can override it.",
          terms: "git automatic pull fast forward",
        },
        {
          kind: "switch",
          id: "removeAgentCreditsOnMerge",
          title: "Remove agent credits when merging",
          description:
            "Remove recognized agent credit lines from merge and squash messages on hosts that support it, keeping human co-authors. Includes auto-merge. Excludes merge queues, stack merges, and existing commits.",
          terms: "coauthor trailers attribution",
        },
        {
          kind: "choice",
          id: "pullRequestMergeMethod",
          title: "Default merge method",
          description:
            "Pull requests start with this method. Last selected reuses whatever you chose most recently on this device.",
          options: {
            last: "Last selected",
            merge: "Merge",
            squash: "Squash and merge",
            rebase: "Rebase and merge",
          },
        },
      ],
    },
    {
      title: "Commits & pull requests",
      fields: [
        {
          kind: "choice",
          id: "commitStyle",
          title: "Commit and pull request writing",
          description:
            "Commit messages and pull request titles and descriptions match each project's history.",
          terms: "style custom instructions conventional commits generate",
          options: {
            repository: "Repository conventions",
            conventional: "Conventional Commits",
            custom: "Custom instructions",
          },
        },
        {
          kind: "switch",
          id: "reviewGuidesEnabled",
          title: "Review guides (beta)",
          description:
            "Add a Guide tab to pull requests. An agent explains the changes and points out decisions that need review.",
          terms: "review guide model instructions tour",
        },
        {
          kind: "guideModel",
          id: "guideProvider",
          title: "Review guide model",
          description:
            "Must be a coding agent. Off uses the writer model, or Codex or Claude if that model is a text generator.",
          when: ({ preferences }) => preferences.reviewGuidesEnabled,
        },
        {
          kind: "prose",
          id: "guideInstructions",
          title: "Review guide instructions",
          description:
            "Your preferences for review guides: what to show first, dwell on, or skip. The guide's format and coverage stay the same.",
          placeholder:
            "Show service interfaces before implementations. Skip test files unless they change behavior. Keep summaries to two sentences.",
          when: ({ preferences }) => preferences.reviewGuidesEnabled,
        },
      ],
      advanced: [
        {
          kind: "switch",
          id: "followChangeRequestTemplates",
          title: "Follow pull request templates",
          description: "Use the repository's pull request template when it has one.",
        },
        {
          kind: "writerModel",
          id: "sourceControlModel",
          title: "Source control writer model",
          description:
            "Model for commit messages, pull request text, and branch or bookmark names. When disabled, use the text generation model configured for this environment.",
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
            "Folder where new worktrees are created, on any drive, such as D:\\worktrees or ~/worktrees. Existing worktrees stay where they are. Leave empty to use the W Code home folder.",
          placeholder: "Default",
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
          description:
            "How new worktrees populate git submodules. Projects and their w.json can override it.",
          options: { recursive: "Recursive", "top-level": "Top level only", none: "Skip" },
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
          description: "Choose how new worktree branches are named from your first message.",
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
            "Appended to the naming prompt. The model returns the complete branch name. No prefix or suffix is added.",
          terms: "worktree prompt custom",
          placeholder: "Use julius/ followed by the issue ID and a short description.",
          when: ({ preferences, mixedBranchNaming }) =>
            !mixedBranchNaming && preferences.branchNaming === "custom",
        },
        {
          kind: "text",
          id: "branchPrefix",
          title: "Branch prefix",
          description: "For example, w or w/ produces w/add-search. Leave empty for no prefix.",
          terms: "worktree branch naming",
          placeholder: "No prefix",
          when: ({ preferences, mixedBranchNaming }) =>
            !mixedBranchNaming && preferences.branchNaming === "static",
        },
      ],
    },
    {
      title: "Cleanup",
      fields: [
        {
          kind: "choice",
          id: "worktreeCleanup",
          title: "Automatic worktree cleanup",
          description: "Use each machine's worktree cleanup settings.",
          options: { inherit: "Inherit", off: "Off", custom: "Custom" },
          when: ({ scope }) => scope === "project",
        },
        {
          kind: "switch",
          id: "worktreeOnDelete",
          title: "Delete worktrees with deleted threads",
          description:
            "Remove unused worktrees when active or archived threads are deleted. Worktrees with local changes are kept.",
          when: showRules,
        },
        {
          kind: "switch",
          id: "worktreeOnMerge",
          title: "Delete merged worktrees",
          description:
            "Remove worktrees whose pull request is merged and whose commits are included in the default branch.",
          when: showRules,
        },
        {
          kind: "number",
          id: "worktreeAfterDays",
          title: "Delete inactive worktrees",
          description:
            "Remove worktrees after their threads have been inactive for this many days. Branches and thread history are kept.",
          unit: "days",
          when: showRules,
        },
      ],
      advanced: [
        {
          kind: "number",
          id: "worktreeSettledAfterDays",
          title: "Delete settled worktrees",
          description:
            "Remove worktrees this many days after their thread settles. Set 0 days to remove them at the next cleanup. Branches and thread history are kept.",
          unit: "days",
          when: showRules,
        },
        {
          kind: "switch",
          id: "worktreeUnchanged",
          title: "Delete unchanged worktrees",
          description: "Remove worktrees with no commits beyond the default branch.",
          when: showRules,
        },
        {
          kind: "choice",
          id: "worktreeKeepWhen",
          title: "Keep worktrees with local changes",
          description:
            "Keeps edits and untracked files. Deletes ignored files, including .env. Kept worktrees lose only installed packages and build caches.",
          terms: "storage cleanup disk node_modules untracked ignored files changes",
          options: {
            "any-local-files": "Any local files",
            "uncommitted-changes": "Uncommitted changes",
            "tracked-changes": "Edited tracked files",
          },
          when: showRules,
        },
      ],
    },
  ],
};
export const providerUpdates: Field = {
  kind: "switch",
  id: "autoUpdateProviders",
  title: "Automatically update provider CLIs",
  description: "Install newer provider CLIs when no agent is working. Needs provider update checks. Pinned or manually installed CLIs are left alone.",
  terms: "background updates install agents",
};
export const healthCheck: Field = {
  kind: "number",
  id: "providerCheckSeconds",
  title: "Health check interval",
  description: "Refresh provider status, versions, and models in the background. Set to 0 to disable.",
  step: 30,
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
export const providerChecks: Field = {
  kind: "switch",
  id: "providerUpdateChecks",
  title: "Provider update checks",
  description: "Check installed provider CLIs for newer available versions and fetch model catalog updates. When off, new models may not appear.",
  terms: "check provider versions models updates",
};
export const keepAwake: Field = {
    kind: "switch",
    id: "keepAwake",
    title: "Keep awake while agents work",
    description:
      "Stop the computer from going to sleep while agents are working, and let it sleep once they finish. Closing a laptop lid still puts it to sleep.",
    terms: "sleep power caffeine",
};
export const continueAfterRestart: Field = {
    kind: "switch",
    id: "continueAfterRestart",
    title: "Continue threads after restarts",
    description:
      "Automatically resume interrupted threads after an update, crash, or machine restart on the selected environments.",
    terms: "resume interrupted crash update",
};
export const outsideUsage: Field = {
    kind: "switch",
    id: "outsideUsage",
    title: "Usage outside W Code",
    description:
      "Count sessions you run in a terminal or another app on the Usage page: Claude Code, Codex, Antigravity, OpenCode, Grok Build and Pi. Their logs are only read, and only on this computer.",
    terms: "tokens cost sessions logs terminal",
};
export const autoUpdate: Field = {
  kind: "switch",
  id: "autoUpdate",
  when: ({updates}) => !!updates,
  title: "Download updates automatically",
  description:
    "Look for a new version every hour and download it in the background. It is installed when you restart W Code, never while an agent works.",
  terms: "upgrade release version",
};


export const threadExtras: Field[] = [
  {
    kind: "switch",
    id: "reuseModel",
    title: "Reuse model and effort",
    description: "Keep the current model and effort when no defaults are set for the same provider.",
  },
  {
    kind: "switch",
    id: "reuseTabs",
    title: "Keep editor tabs",
    description: "Bring the current files into each new thread.",
  },
  {
    kind: "switch",
    id: "generateTitles",
    title: "Generate thread titles",
    description:
      "Write a title from the first message of a new thread. When off, the start of the message is the title.",
  },
];

export const allFields: Field[] = [
  ...threadExtras,
  ...Object.values(pages).flatMap((page) =>
    page.flatMap(({ fields, advanced = [] }) => [...fields, ...advanced]),
  ),
  providerUpdates,
  healthCheck,
  compactIdle,
  providerChecks, continueAfterRestart, keepAwake, outsideUsage,
  autoUpdate,
  ...labs,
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
  texts: [
    group,
    field.description,
    ...Object.values(field.descriptions ?? {}),
    ...("options" in field ? Object.values(field.options) : []),
  ],
  terms: field.terms,
});
export const searchItems: Result[] = [
  ...threadExtras.map(field => result("Projects", "Thread defaults", field)),
  { page: "Browser", id: "browserDefaultProfile", title: "Default browser profile", terms: "new tab profile sign-ins cookies" },
  {
    page: "Devices",
    id: "deviceMachines",
    title: "Device sources",
    terms:
      "device hosts ssh remote mac mini identity key connection eas expo cloud simlock pool gateway local simulators",
  },
  {page:"Devices",id:"localSimulators",title:"Local simulators",terms:"simulator support xcode android studio sdk avd runtime"},
  ...Object.entries(pages).flatMap(([page, groups]) =>
    groups.flatMap(({ title, fields, advanced = [] }) =>
      [...fields, ...advanced].map((field) => result(page as Page, title, field)),
    ),
  ),
  result("Providers", "Advanced", providerUpdates),
  result("Providers", "Advanced", healthCheck),
  result("Providers", "Advanced", compactIdle),
  result("Maintenance", "Updates", autoUpdate),
  result("Providers", "Advanced", outsideUsage),
  result("Maintenance", "Updates", providerChecks),
  result("Maintenance", "Updates", continueAfterRestart),
  result("Maintenance", "Background activity", keepAwake),
  {page:"Maintenance", id:"backgroundProfile", title:"Background activity", terms:"balanced battery saver performance advanced shared policy Git fetch interval power monitor idle host client locked low power provider health"},
  {page:"Maintenance", id:"browserArtifactsAfterDays", title:"Delete old browser artifacts", terms:"storage retention cleanup captures recordings days"},
  {page:"Maintenance", id:"logsAfterDays", title:"Delete old rotated logs", terms:"storage retention cleanup days"},
  {page:"Maintenance", id:"cleanup", title:"Delete now", terms:"storage cleanup last run results removed kept failed"},
  {page:"Maintenance", id:"agentFeedback", title:"Agent feedback", terms:"automatic when I ask diagnostics reports"},
  ...labs.map((field) => result("Labs", "Beta", field)),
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
    title: "Usage sources",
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
  { page: "Keybindings", id: "keybindings", title: "Keybindings", terms: "keyboard shortcuts hotkeys commands bindings json" },
  ...commandIds.map((id) => ({
    page: "Keybindings" as const,
    id: "key-" + id,
    title: commands[id].title,
    terms: id + " keyboard keybindings shortcuts " + commands[id].rules.map(({ key }) => key).join(" "),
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
    terms: "version control installed rescan source control providers",
  },
  {
    page: "Source control & issues",
    id: "jj",
    title: "Jujutsu",
    terms: "jj version control",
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
    terms: "account sign in token issues issue trackers source control providers " + services[id].offers,
  })),
  {
    page: "Source control & issues",
    id: "cursor-origin",
    title: "Cursor Origin",
    terms: "origin CLI account sign in pull requests rescan",
  },
  { page:"Environments",id:"local",title:"Local environment", terms:"turn off on disable enable local server agents remote only restart",when:({desktop})=>desktop },
  { page:"Environments",id:"remote-environments",title:"Environments",terms:"add pair backend host code ssh config agent tunnel saved w connect map routes" },
  { page:"Environments",id:"linked-environments",title:"Linked environments",terms:"link peer another machine vps agents work there handoff pairing code" },
  { page:"Environments",id:"load-balancing",title:"Load balancing",terms:"automatic machine resources cpu memory capacity preference weight shared projects" },
  { page:"Environments",id:"pull-request-routing",title:"Pull request sharing",terms:"routing trusted credentials permissions read actions source control" },
  ...[
    ["all-clients", "Clients on every environment", "authorized devices browsers sessions revoke pairing create link sign out"],
    ["connections-environment", "This machine", "environment icon rename pin permissions version"],
    ["network-access", "Network access", "expose backend remote pairing LAN interface host"],
    ["tailscale-https", "Tailscale HTTPS", "serve magicdns endpoint port"],
    ["wsl-backend", "WSL backend", "windows linux distro"],
    ["w-connect", "W Connect", "tunnel relay cloud other devices remote"],
    ["hold-webhooks-while-offline","Hold webhooks while offline","automations relay queue mailbox"],
    ["mcp-url", "MCP URL", "outside agents Claude Codex address copy"],
    ["connect-device-approval", "Require approval for new devices", "join requests discovery"],
    ["publish-agent-activity", "Publish agent activity", "phone alerts push notifications mobile"],
    ["preview-tunnel", "Preview tunnel", "dev servers port forwarding browser localhost"],
  ].map(([id,title,terms]) => ({page: "Sharing & access" as const, id,title,terms})),
  { page: "Maintenance", id: "diagnostics", title: "Diagnostics", terms: "status refresh CLI" },
  {
    page: "Diagnostics",
    id: "storage",
    title: "Storage",
    terms: "disk space size clean up clear delete compact database log temporary files secrets",
  },
  {
    page: "Diagnostics",
    id: "report",
    title: "Diagnostics report",
    terms: "report a problem logs events errors copy save export",
  },
  {
    page: "Diagnostics",
    id: "resources",
    title: "Memory and CPU",
    terms: "resource history usage over time ram processor load chart",
  },
  {
    page: "Diagnostics",
    id: "processes",
    title: "Processes",
    terms: "stop end kill process task manager cpu memory pid",
  },
  { page: "About", id: "update", title: "Version", terms: "about W Code check for updates download install upgrade release restart" },
  { page: "About", id: "update-track", title: "Update track", terms: "release channel stable latest nightly prerelease", when: ({desktop,updates}) => desktop || !!updates },
  { page: "About", id: "cli-command", title: "w-code command", terms: "cli terminal shell path install command line", when: ({cliCommand}) => !!cliCommand },
  { page: "About", id: "mobile-app", title: "Mobile app", terms: "phone tablet iPhone iPad iOS Android App Store Google Play QR" },
  { page: "About", id: "setup", title: "Welcome page", terms: "onboarding setup first run getting started agents import projects sign in", when: ({paired}) => !paired },
  { page: "About", id: "privacy-policy", title: "Privacy policy", terms: "legal telemetry analytics usage data tracking opt out" },
  { page: "About", id: "licenses", title: "Open source licenses", terms: "legal third-party notices" },
  { page: "Archive", id: "archive", title: "Archived threads", terms: "restore reopen deleted history projects unarchive" },
  {
    page: "Scheduled tasks",
    id: "tasks",
    title: "Scheduled tasks",
    terms: "schedule timer recurring automation prompt daily weekly interval run now webhook url new task templates gate script coalesce delivery",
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
    page: "Diagnostics",
    id: "frontend",
    title: "Custom frontend",
    terms:
      "desktop development server url hot reload index.html build folder fork replace restore bundled",
    when: ({ desktop }) => desktop,
  },
  {
    page: "Diagnostics",
    id: "frontend-window",
    title: "Separate frontend window",
    terms: "desktop index.html custom",
    when: ({ desktop }) => desktop,
  },
];
export function searchSettings(query: string, context: Omit<Context, "scope"> & { scope?: Scope }) {
  const words = lower(query.trim().normalize("NFC")).split(/\s+/);
  return searchItems
    .filter((item) => {
      if (item.page === "Worktrees" && context.scope === "project" && item.id === "worktreeFolder") return false;
      const texts = [item.title, item.page, ...(item.texts ?? [])];
      const text = lower([...texts, ...texts.map(numbered), item.terms].join(" "));
      return (
        words.every((word) => text.includes(word)) &&
        (item.id === "promptFont" ||
          item.id === "terminalFont" ||
          (item.when?.({
            ...context,
            scope: item.page === "Worktrees" ? context.scope ?? "device" : "device",
          }) ?? true))
      );
    })
    .sort(
      (a, b) =>
        Number(lower(numbered(b.title)).startsWith(words[0])) -
        Number(lower(numbered(a.title)).startsWith(words[0])),
    );
}
