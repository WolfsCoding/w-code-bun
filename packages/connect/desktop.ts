import { join } from "node:path";
import { browserCallback } from "./browser";
import { osSecrets } from "./secrets";
import { createAccount } from "./session";

/** The W Connect account of a trusted local host: one per process and profile directory. */
export function desktopAccount(profile: string, web: string) {
  return createAccount({
    secrets: osSecrets(profile),
    assets: web,
    // A verify run must leave the user's w-code: links alone.
    callback:
      process.env.WCB_VERIFY === "1"
        ? undefined
        : browserCallback(join(web, "account", "callback.js"), join(profile, "connect-callback")),
  });
}
