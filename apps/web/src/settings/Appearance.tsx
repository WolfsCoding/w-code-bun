import { ThemeSection } from "../themes/ThemeSection";
import type { SettingsController } from "./preferences";

export function Appearance(props: { controller: SettingsController; desktop: boolean }) {
  return <ThemeSection {...props} />;
}
