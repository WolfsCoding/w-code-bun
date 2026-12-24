// Follows CommandPaletteThemeItems.tsx of T3 Code.
import { Palette } from "lucide-react";
import { library, modesOf } from "../../../packages/themes";
import type { Action } from "../ui/dialogs";
import type { SettingsController } from "../settings/preferences";

const modes = ["system", "light", "dark"] as const;
const names = { system: "System", light: "Light", dark: "Dark" };

export function themeItems({ preferences, activeTheme, write }: SettingsController): Action[] {
  return library(preferences.customThemes).map((theme) => {
    const halves = modesOf(theme);
    const hint = theme.id === activeTheme.id ? "Current" : undefined;
    return [
      theme.name,
      () => write("device", Object.fromEntries(halves.map((half) => [`${half}Theme`, theme.id]))),
      hint ?? (halves.length > 1 ? undefined : `For ${halves[0]} mode`),
      <Palette />,
    ];
  });
}

/** Goes on to the next of system, light and dark, and returns what to say about it. */
export function cycleAppearance({ preferences, write }: SettingsController) {
  const mode = modes[(modes.indexOf(preferences.mode) + 1) % modes.length];
  write("device", { mode });
  return "Appearance: " + names[mode];
}
