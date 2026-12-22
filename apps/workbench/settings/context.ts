import { createContext, use } from "react";
import { defaults } from "../../../packages/preferences";

/** The resolved settings, for the parts of the workbench that only read one or two of them. */
export const PreferencesContext = createContext(defaults);
export const usePreferences = () => use(PreferencesContext);
