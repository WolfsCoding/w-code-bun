import { join } from "node:path";
import { browserCallback } from "@w-code/connect/browser";
import { osSecrets } from "@w-code/connect/secrets";
import { createAccount } from "@w-code/connect/session";
import { lockDatabase } from "..";

/**
 * The W Connect account of a trusted local host: one per process and profile directory.
 * Takes the profile first, so a second app fails before it touches the w-code: links or a
 * sign-in the first one has waiting.
 */
export function desktopAccount(profile: string, web: string, database: string, scheme?: string) {
  lockDatabase(database);
  return createAccount({
    secrets: osSecrets(profile),
    assets: web,
    // A verify run must leave the user's w-code: links alone.
    callback:
      process.env.WCB_VERIFY === "1"
        ? undefined
        : browserCallback(
            join(web, "account", "callback.js"),
            join(profile, "connect-callback"),
            scheme,
          ),
  });
}
