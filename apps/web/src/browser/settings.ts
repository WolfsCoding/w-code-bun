import { searchEngines, zooms } from "@w-code/browser/types";
import type { Section } from "../settings/catalog";

// Mirrors T3 Code's BrowserSettingsPanel. See NOTICE.md.
export const browserSettings: Section[] = [
  {
    title: "Agent access",
    fields: [
      {
        kind: "switch",
        id: "agentBrowser",
        resetLabel: "Reset default browser access to default",
        title: "Agent browser access",
        description: "Allow agents to use the shared browser. Projects can override it.",
        terms: "allow disable enable open drive preview tools sessions project override",
      },
    ],
  },
  {
    title: "Browsing",
    fields: [
      {
        kind: "browserProfiles",
        id: "browserDefaultProfile",
        title: "Browser profiles",
        description:
          "Profiles separate cookies and logins. Incognito data is cleared when the app closes.",
        terms: "default browser profile clear cookies cache import sign-ins",
      },
      {
        kind: "choice",
        id: "browserLinkTarget",
        resetLabel: "Reset link target to default",
        title: "Open links in",
        description:
          "Where links in the chat and terminal open. Hold ⌘ or Ctrl while clicking a link to open it in your default browser either way.",
        terms: "links default browser in-app external open",
        options: { system: "Your default browser", app: "W Code" },
      },
      {
        kind: "switch",
        id: "browserAutoShowFloatingPreview",
        resetLabel: "Reset auto-show floating preview to default",
        title: "Auto-show floating preview",
        description:
          "Show the floating preview when an agent opens a browser or device unless the agent says otherwise, and when you close the right panel.",
        terms: "agent opens browser device simulator pop into view hide",
      },
      {
        kind: "choice",
        id: "browserSearch",
        resetLabel: "Reset search engine to default",
        title: "Search engine",
        description: "What the address bar searches when you type something that isn't a URL.",
        terms: "address bar custom search url",
        options: {
          ...Object.fromEntries(Object.entries(searchEngines).map(([id, { name }]) => [id, name])),
          custom: "Custom",
        },
      },
      {
        kind: "text",
        id: "browserSearchUrl",
        title: "Custom search URL",
        description: "Use %s where the search terms go.",
        placeholder: "https://example.com/search?q=%s",
        when: ({ preferences }) => preferences.browserSearch === "custom",
      },
    ],
    advanced: [
      {
        kind: "viewport",
        id: "browserSize",
        resetLabel: "Reset default browser viewport to default",
        title: "Default browser viewport",
        description:
          "Tab size for you and agents. Fill fits the panel; other sizes show the device toolbar.",
        terms: "preview size width height device desktop mobile rotate responsive",
      },
      {
        kind: "numericChoice",
        id: "browserZoom",
        resetLabel: "Reset default browser zoom to default",
        title: "Default browser zoom",
        description: "Page zoom applied to new browser tabs.",
        terms: "preview page scale tabs percent",
        options: Object.fromEntries(
          zooms.map((level) => {
            const value = Math.round(level * 100);
            return [value, value + "%"];
          }),
        ),
      },
      {
        kind: "choice",
        id: "browserScheme",
        resetLabel: "Reset default browser appearance to default",
        title: "Default browser appearance",
        description: "The color scheme pages are told to prefer. System follows your OS setting.",
        terms: "preview color scheme light dark system os",
        options: { system: "System", light: "Light", dark: "Dark" },
      },
    ],
  },
  {
    title: "Recordings",
    fields: [
      {
        kind: "numericChoice",
        id: "browserRecordingFrameRate",
        resetLabel: "Reset browser recording frame rate to default",
        title: "Browser recording frame rate",
        description: "Maximum recording rate. 30 fps saves CPU and storage; 60 fps is smoother.",
        options: { 30: "30 fps", 60: "60 fps" },
      },
      {
        kind: "switch",
        id: "browserRecordingShowKeyPresses",
        title: "Show key presses in recordings",
        description: "Show pressed keys and shortcuts in new recordings. Password fields are excluded.",
        terms: "preview keyboard shortcuts keystrokes overlay capture",
      },
      {
        kind: "switch",
        id: "browserRecordingShowMousePresses",
        title: "Show mouse presses in recordings",
        description: "Highlight mouse presses and held buttons in new recordings.",
        terms: "preview clicks buttons drag overlay capture",
      },
    ],
  },
];
