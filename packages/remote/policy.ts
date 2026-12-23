import type { Methods } from "../protocol";

/**
 * Calls only the app on this computer may make. Every other one is open to paired devices,
 * which have the terminal anyway. Guests reach none: their routes are in guests.ts.
 */
const methods: (keyof Methods)[] = [
  // Who gets in, and this computer's way to other machines.
  "access",
  "connect",
  "guests",
  "machines",
  "moveThread",
  // Windows and dialogs that would open on this computer's screen.
  "pickFolder",
  "openBuiltin",
  "openFrontend",
  "useFrontend",
  "restoreFrontend",
  "revealEntry",
  "windowTitle",
];
export const localOnly: ReadonlySet<string> = new Set(methods);
