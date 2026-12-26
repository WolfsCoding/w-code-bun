import type { McpServer } from "@w-code/mcp";
import { refreshGrant, SignInEnded, type Grant } from "@w-code/mcp/oauth";
import type { McpSecrets } from "./mcp";
import type { OnePassword } from "../system/onePassword";

/** Characters per entry of the credential store. Everything written is ASCII. */
const chunk = 2400;

/** Keeps sign-ins in the credential store. One can be larger than an entry, so it may take several. */
export function grantStore(secrets: McpSecrets, vault: OnePassword) {
  const renewals = new Map<string, Promise<Grant>>();
  async function read(keys: string[]): Promise<Grant> {
    const parts = await Promise.all(
      keys.map((key) =>
        secrets(key)
          .get()
          .catch(() => null),
      ),
    );
    if (parts.includes(null)) throw new SignInEnded("The saved sign-in is gone.");
    return JSON.parse(parts.join(""));
  }
  async function current(
    { grant: keys = [], client }: McpServer,
    replace: (grant?: Grant) => Promise<unknown>,
  ) {
    let left = 0;
    let grant: Grant | undefined;
    try {
      grant = await read(keys);
      left = (grant.expires ?? Infinity) - Date.now();
      if (left > (grant.refresh ? 5 * 60 * 1000 : 0)) return grant;
      const saved = client?.secret;
      const secret = saved && "secret" in saved ? await secrets(saved.secret).get() : undefined;
      const next = await refreshGrant(grant, secret ? await vault.reveal(secret) : undefined);
      await replace(next);
      return next;
    } catch (error) {
      if (error instanceof SignInEnded) {
        await replace();
        throw Error("The sign-in has ended. Sign in again under Settings → Tools.");
      }
      // The provider may be away for a moment while the old token still works.
      if (grant && left > 0) return grant;
      throw error;
    }
  }
  return {
    /** Fills `keys` as it goes, so the caller can delete what a failed save left behind. */
    async write(grant: Grant, keys: string[], signal: AbortSignal) {
      const text = JSON.stringify(grant).replace(
        /[^\x20-\x7e]/g,
        (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
      );
      for (let start = 0; start < text.length; start += chunk) {
        signal.throwIfAborted();
        const key = crypto.randomUUID();
        keys.push(key);
        await secrets(key)
          .set(text.slice(start, start + chunk))
          .catch(() => {
            throw Error("The credential store of this computer did not take the sign-in.");
          });
      }
    },
    /**
     * The access token, renewed when it is about to expire. `replace` saves the new sign-in, or
     * drops one that ended. Many providers take a refresh token only once, so turns that start
     * together share one renewal.
     */
    async token(server: McpServer, replace: (grant?: Grant) => Promise<unknown>) {
      const id = server.grant?.join() ?? "";
      let renewal = renewals.get(id);
      if (!renewal) {
        renewal = current(server, replace).finally(() => renewals.delete(id));
        renewals.set(id, renewal);
      }
      return (await renewal).access;
    },
  };
}
