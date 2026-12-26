import type { Methods } from "@w-code/contracts";

/**
 * Calls only the app on this computer may make. Every other one is open to paired devices,
 * which have the terminal anyway. Guests reach none: their routes are in guests.ts.
 */
const methods: (keyof Methods)[] = [
  // Who gets in, and this computer's way to other machines.
  "access",
  "connect",
  "guests",
  "outsideAgents",
  "machines",
  "moveThread",
  // Windows and dialogs that would open on this computer's screen.
  "pickFolder",
  "openBuiltin",
  "openFrontend",
  "openLink",
  "quit",
  "useFrontend",
  "restoreFrontend",
  "revealEntry",
  "revealReplyFile",
  "copyFile",
  "openIn",
  "openTargets",
  "windowTitle",
  "windowBadge",
  "popOut",
  "popIn",
  "showMainWindow",
  "saveDiagnostics",
  "revealAttachment",
  // Links that were opened on this computer. Whoever takes them first has them.
  "takePromptLinks",
  // The first start and new versions of the app on this computer.
  "finishSetup",
  "checkForUpdate",
  "installUpdate",
  // Pictures of this computer's screen.
  "snapShots",
  "pauseSnapShots",
];
export const localOnly: ReadonlySet<string> = new Set(methods);
