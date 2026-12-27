import { discoverable, serverAccount } from "./discovery";
import type { Database } from "bun:sqlite";
import type { SecretStore } from "@w-code/connect/secrets";
import { connect, identify } from "./connect";
import { ServiceError, type Fetch } from "./http";
import {
  trackers,
  hostOf,
  services,
  siteOf,
  type ForgeAccount,
  type ServiceId,
  type SignIn,
} from "./services";

/** The credential store holds the token under `secret`, a random name. The row never has it. */
export type SavedAccount = ForgeAccount & { secret: string; email?: string; user?: string };

/** The largest value Windows Credential Manager takes. */
const maxToken = 2500;

function read(input: unknown): SignIn & { service: ServiceId } {
  const value = input as SignIn;
  if (
    typeof value !== "object" ||
    !value ||
    !Object.hasOwn(services, value.service) ||
    typeof value.token !== "string" ||
    [value.address, value.sshHost, value.email].some(
      (text) => text !== undefined && (typeof text !== "string" || text.length > 500),
    )
  )
    throw Error("Invalid sign-in");
  const { name, token, email } = services[value.service];
  if (
    email &&
    !(value.service === "bitbucket" && value.accessToken === true) &&
    !/^[^\s:@]+@[^\s:@]+$/.test(value.email?.trim() ?? "")
  )
    throw Error(`Enter the email address of your ${name} account.`);
  // A header takes visible ASCII only.
  if (!/^[\x21-\x7e]+$/.test(value.token.trim()) || value.token.trim().length > maxToken)
    throw Error(`Enter your ${token.label}.`);
  const sshHost = value.sshHost?.trim().toLowerCase();
  if (sshHost && !/^[a-z0-9.-]+$/.test(sshHost))
    throw Error("Enter the SSH host without a user, port or path.");
  return { ...value, sshHost };
}

export function forgeAccounts(db: Database, secrets: (key: string) => SecretStore, request?: Fetch) {
  db.run("CREATE TABLE IF NOT EXISTS forgeAccounts(id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const rows = db.query<{ data: string }, []>("SELECT data FROM forgeAccounts ORDER BY rowid");
  const write = db.query("INSERT INTO forgeAccounts VALUES (?,?)");
  const drop = db.query("DELETE FROM forgeAccounts WHERE id=?");
  const stored = () => rows.all().map((row): SavedAccount => JSON.parse(row.data));
  type Discovered = NonNullable<Awaited<ReturnType<typeof serverAccount>>>;
  const external = new Map<string, Discovered>();
  const list = () => {
    const saved = stored();
    return [
      ...saved,
      ...Array.from(external.values())
        .filter(({ account }) => !saved.some((a) => a.site === account.site))
        .map((item) => item.account),
    ];
  };
  const entries = () =>
    list().map(({ id, service, site, sshHost, login, source, trackerAccount }): ForgeAccount => ({
      ...(source && { source }),
      ...(trackerAccount && { trackerAccount }),
      id,
      service,
      site,
      sshHost,
      login,
    }));
  // A leftover entry is unreachable without its name, so a failed delete does not undo the change.
  const forget = (key: string) =>
    secrets(key)
      .delete()
      .catch(() => {});
  let queue: Promise<unknown> = Promise.resolve();
  function change(work: () => Promise<unknown>) {
    const done = queue.then(work).then(entries);
    queue = done.catch(() => {});
    return done;
  }
  const scanned = new Map<string, number>();
  const running = new Map<string, Promise<void>>();
  async function discover(host?: string) {
    // Injected transports never consult an actual CLI or a user's environment.
    if (!request)
      await Promise.all(
        discoverable.map(async (service) => {
          const site = services[service].site!;
          if (host && (host !== hostOf(site) || (scanned.get(site) ?? 0) > Date.now())) return;
          if (stored().some((item) => item.site === site)) return;
          if (running.has(site)) return running.get(site);
          const work = serverAccount(service)
            .catch(() => undefined)
            .then((result) => {
              if (result) external.set(site, result);
              else external.delete(site);
              scanned.set(site, Date.now() + (result ? 120000 : 10000));
            })
            .finally(() => running.delete(site));
          running.set(site, work);
          await work;
        }),
      );
    return entries();
  }
  return {
    discover,
    list,
    entries,
    signIn: (input: unknown) =>
      change(async () => {
        const { service, address, sshHost, ...typed } = read(input);
        const token = typed.token.trim();
        const email =
          services[service].email && !(service === "bitbucket" && typed.accessToken)
            ? typed.email?.trim()
            : undefined;
        // Linear names its address only once it knows the token.
        const site = service === "linear" ? "https://linear.app" : siteOf(service, address);
        const owner =
          service === "bitbucket" && !email
            ? ({ login: "Access token" } as { login: string; site?: string; user?: string })
            : await identify(service, { site, email, token }, request).catch((error) => {
                if (!(error instanceof ServiceError) || error.status !== 401) throw error;
                throw Error(
                  `${services[service].name} did not accept this ${email ? "email and token" : "token"}.`,
                );
              });
        const tracker = trackers.includes(service);
        const siteAccounts = stored().filter((other) => other.site === (owner.site ?? site));
        const replaced = tracker
          ? siteAccounts.filter(
              (other) =>
                other.service === service &&
                (owner.user && other.user ? owner.user === other.user : other.login === owner.login),
            )
          : siteAccounts;
        const id = replaced[0]?.trackerAccount ?? crypto.randomUUID();
        const extra =
          tracker && (replaced[0]?.trackerAccount || (!replaced.length && siteAccounts.length));
        const secret = crypto.randomUUID();
        const account: SavedAccount = {
          id,
          service,
          site: owner.site ?? site,
          ...(extra ? { trackerAccount: id } : {}),
          ...(sshHost && services[service].hostLabels ? { sshHost } : {}),
          ...(email && { email }),
          login: owner.login,
          ...(owner.user && { user: owner.user }),
          secret,
        };
        await secrets(secret)
          .set(token)
          .catch(() => {
            throw Error("The credential store of this computer did not take your token.");
          });
        // Each code host has one matching credential. Trackers can select a second login explicitly.
        db.transaction(() => {
          for (const other of replaced) drop.run(other.id);
          write.run(id, JSON.stringify(account));
        })();
        await Promise.all(replaced.map((other) => forget(other.secret)));
      }),
    signOut: (id: unknown) =>
      change(async () => {
        const account = stored().find((item) => item.id === id);
        if (!account) return;
        drop.run(account.id);
        await forget(account.secret);
      }),
    /** The API of an account. This is the one place that reads a token back. */
    async open({ service, site, email, secret, source }: SavedAccount) {
      if (source) {
        const found = external.get(site);
        if (!found || found.account.secret !== secret || found.account.service !== service)
          throw Error("Rescan sign-ins in Source control & issues.");
        return connect(service, { site, email, token: found.token }, request);
      }
      const token = await secrets(secret)
        .get()
        .catch(() => null);
      if (!token)
        throw Error(
          `The saved token for ${hostOf(site)} is gone. Sign in to ${services[service].name} again in Settings.`,
        );
      return connect(service, { site, email, token }, request);
    },
  };
}
export type ForgeAccounts = ReturnType<typeof forgeAccounts>;
