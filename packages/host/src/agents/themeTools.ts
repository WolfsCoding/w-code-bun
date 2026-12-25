// The tools and their wording follow T3 Code apps/server/src/mcp/toolkits/theme. See NOTICE.md.
import { resolvePreferences, type StoredPreferences, type PreferencePatch } from "@w-code/preferences";
import {
  ansiKeys,
  appearances,
  freeId,
  library,
  modesOf,
  roles,
  syntaxKeys,
  type ThemeEntry,
} from "@w-code/themes";
import { maxThemeFile, parseTheme, serializeTheme } from "@w-code/themes/files";
import { agentTool, type AgentTool } from "./agentServer";

type Deps = {
  read: () => StoredPreferences;
  update: (scope: "device", patch: PreferencePatch) => void;
  /** Tells the open pages that the settings changed. */
  changed: () => void;
};

const guide = `A theme file is JSON:
{ "version": 1, "name": "Harbor", "appearance": "dark", "canvas": "#101820", "accent": "#2f9bd8",
  "colors": { "canvas": "#101820", "accent": "#2f9bd8" } }
Every color you leave out of "colors" follows from canvas and accent, so give only those the user cares about. Colors are hex. Keep text readable on its background.
- "colors": ${roles.join(", ")}.
- "variants": { "light": { … } } or { "dark": { … } } holds the "colors" of the other appearance.
- "syntax": { "dark": { "keyword": { "color": "#ff9e64" } } } colors code: ${syntaxKeys.join(", ")}.
- "ansi": { "dark": { "red": "#ff5566" } } colors the terminal: ${ansiKeys.join(", ")}.
- "css": a style sheet for what colors cannot do. It stays off until the user turns it on.`;

/** Lets an agent restyle W Code when the user asks for it. */
export function themeTools({ read, update, changed }: Deps): AgentTool[] {
  const settings = () => resolvePreferences(read(), "device");
  function current() {
    const { mode, lightTheme, darkTheme } = settings();
    return { mode, light: lightTheme, dark: darkTheme };
  }
  function find(id: string) {
    const theme = library(settings().customThemes).find((item) => item.id === id);
    if (!theme) throw Error("Unknown theme. Use an id from read_theme.");
    return theme;
  }
  /** The theme a file describes: a new one, or a new version of `id`. */
  function parsed(file: string, id?: string): ThemeEntry {
    const { customThemes } = settings();
    const theme = parseTheme(file);
    if (id === undefined) return { ...theme, id: freeId(theme.name, customThemes) } as ThemeEntry;
    const old = Object.hasOwn(customThemes, id) ? customThemes[id] : undefined;
    if (!old) throw Error("Only the user's own themes can be changed. Leave out id to add this one.");
    // The user agreed to the style sheet they saw, not to another one.
    const cssOn = !!old.cssOn && old.css === theme.css;
    return { ...theme, id, ...(cssOn ? { cssOn } : {}) } as ThemeEntry;
  }

  return [
    agentTool({
      name: "read_theme",
      description:
        "Read the themes of W Code itself, which ones are in use, and how to write one. Call before set_theme.",
      effect: "read",
      fields: {
        id: { type: "string", maxLength: 48, description: "Also return this theme's file." },
      },
      async run({ id }) {
        const { customThemes } = settings();
        return {
          current: current(),
          themes: library(customThemes).map((theme) => ({
            id: theme.id,
            name: theme.name,
            appearances: modesOf(theme),
            ...(Object.hasOwn(customThemes, theme.id) ? { own: true } : {}),
            ...(theme.css ? { css: theme.cssOn ? "on" : "off" } : {}),
          })),
          ...(id === undefined ? {} : { file: JSON.parse(serializeTheme(find(id))) }),
          guide,
        };
      },
    }),
    agentTool({
      name: "set_theme",
      description:
        "Restyle W Code itself, only when the user asks. `id` switches to a theme from read_theme. `theme` adds a new theme and switches to it, or with `id` changes one of the user's own themes. `mode` sets light, dark or system. Never edit W Code's settings files for this.",
      effect: "app",
      offered: (caller) => !caller.delegate,
      fields: {
        id: { type: "string", maxLength: 48 },
        theme: {
          type: "string",
          maxLength: maxThemeFile,
          description: "A theme file as JSON text. read_theme says how to write one.",
        },
        use_for: {
          type: "string",
          enum: [...appearances, "both"],
          description: "Default: every appearance the theme has.",
        },
        mode: { type: "string", enum: ["light", "dark", "system"] },
      },
      check({ id, theme, use_for, mode }) {
        if (id === undefined && theme === undefined) {
          if (mode === undefined) throw Error("Give id, theme or mode.");
          if (use_for !== undefined) throw Error("use_for needs id or theme.");
          return;
        }
        const wanted = theme === undefined ? find(id!) : parsed(theme, id);
        const missing = appearances.find(
          (half) => (use_for === half || use_for === "both") && !wanted[half],
        );
        if (missing) throw Error(`${wanted.name} has no ${missing} appearance.`);
      },
      async run({ id, theme, use_for = "both", mode }) {
        const added = theme === undefined ? undefined : parsed(theme, id);
        const wanted = added ?? (id === undefined ? undefined : find(id));
        const halves = wanted
          ? modesOf(wanted).filter((half) => use_for === "both" || use_for === half)
          : [];
        const before = current();
        update("device", {
          ...(added ? { customThemes: { [added.id]: added } } : {}),
          ...Object.fromEntries(halves.map((half) => [`${half}Theme`, wanted!.id])),
          ...(mode === undefined ? {} : { mode }),
        });
        changed();
        return {
          current: current(),
          before,
          ...(added?.css && !added.cssOn
            ? {
                note: "The theme's CSS is off. The user can try it with Custom CSS under Settings → Appearance.",
              }
            : {}),
        };
      },
    }),
  ];
}
