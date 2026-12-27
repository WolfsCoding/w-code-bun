import { createContext, use } from "react";
import { defaults } from "@w-code/preferences";

/** The resolved settings, for the parts of the workbench that only read one or two of them. */
export const PreferencesContext = createContext(defaults);
export const usePreferences = () => use(PreferencesContext);

/** Check at the time of a scroll or Web Animation, just as the CSS media query does. */
export const allowsMotion = (reducedMotion: boolean) =>
  !reducedMotion && !matchMedia("(prefers-reduced-motion: reduce)").matches;
