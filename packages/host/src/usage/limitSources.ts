import type { Database } from "bun:sqlite";
import {
  readLimitSource,
  SourceError,
  sourceUrl,
  type LimitSourceKind,
  type SourceReading,
} from "@w-code/agents/limitSources";
import type { McpSecrets } from "../mcp/mcp";

export type LimitSource = {
  id: string;
  kind: LimitSourceKind;
  label: string;
  url: string;
  /** Whether a token is kept for it. The token itself never leaves the host. */
  token: boolean;
};
export type LimitSourceInput = { kind: LimitSourceKind; label: string; url: string; token: string };
export type SourceLimits = { id: string; kind: LimitSourceKind; label: string; checkedAt: number } & (
  SourceReading | { error: string }
);

type Stored = Omit<LimitSource, "token"> & { secret?: string };
const MOST = 20;

function checked(input: unknown): LimitSourceInput {
  const { kind, label, url, token } = (input ?? {}) as Record<string, unknown>;
  if (
    (kind !== "http" && kind !== "hub") ||
    typeof label !== "string" ||
    label.length > 80 ||
    typeof url !== "string" ||
    url.length > 2000 ||
    typeof token !== "string" ||
    token.length > 4000 ||
    /[^\x21-\x7e]/.test(token)
  )
    throw Error("Invalid quota source");
  if (!sourceUrl(url, kind)) throw Error("Enter an http or https address without a user name.");
  return { kind, label: label.trim(), url: url.trim(), token };
}
const originOf = ({ url, kind }: Pick<Stored, "url" | "kind">) => sourceUrl(url, kind)?.origin;

/** The quota sources the user added. Their tokens are in the credential store only. */
export function limitSources(db: Database, secrets: McpSecrets, signal: AbortSignal) {
  db.run("CREATE TABLE IF NOT EXISTS limitSources(id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const rows = db.query<{ data: string }, []>("SELECT data FROM limitSources ORDER BY rowid");
  const write = db.query(
    "INSERT INTO limitSources VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
  );
  const drop = db.query("DELETE FROM limitSources WHERE id=?");
  const stored = () => rows.all().map((row): Stored => JSON.parse(row.data));
  const list = () =>
    stored().map(({ secret, ...source }): LimitSource => ({ ...source, token: secret !== undefined }));
  // No row names the entry any more, so one that cannot be deleted is only a leftover.
  const forget = (secret: string) =>
    secrets(secret)
      .delete()
      .catch(() => {});
  return {
    list,
    /** Adds a source, or changes the one with the ID. That one keeps its token when none is given. */
    async save(input: unknown, changed?: unknown) {
      const { token, ...source } = checked(input);
      const before = changed == null ? undefined : stored().find((item) => item.id === changed);
      if (changed != null && !before) throw Error("This quota source no longer exists.");
      if (before && before.kind !== source.kind) throw Error("Invalid quota source");
      if (!before && stored().length >= MOST) throw Error(`You can add up to ${MOST} quota sources.`);
      // A saved token goes to no other server than the one it was entered for.
      if (before?.secret && !token && originOf(before) !== originOf(source))
        throw Error("The address is on another server. Enter the key or token for it.");
      if (source.kind === "hub" && !token && !before?.secret)
        throw Error("A hub needs its management key.");
      const label = source.label || sourceUrl(source.url, source.kind)!.host;
      const secret = token ? "limits-" + crypto.randomUUID() : before?.secret;
      if (secret && token)
        await secrets(secret)
          .set(token)
          .catch(() => {
            throw Error("The credential store of this computer did not take the token.");
          });
      const id = before?.id ?? crypto.randomUUID();
      write.run(id, JSON.stringify({ ...source, id, label, secret } satisfies Stored));
      if (before?.secret && before.secret !== secret) await forget(before.secret);
      return list();
    },
    async remove(id: unknown) {
      const source = stored().find((item) => item.id === id);
      if (!source) throw Error("This quota source no longer exists.");
      drop.run(source.id);
      if (source.secret) await forget(source.secret);
      return list();
    },
    read: () =>
      Promise.all(
        stored().map(async ({ id, kind, label, url, secret }): Promise<SourceLimits> => {
          const answer = (async () => {
            const token = secret
              ? await secrets(secret)
                  .get()
                  .catch(() => null)
              : "";
            if (token === null)
              throw new SourceError(
                "Its token is not in this computer's credential store. Edit the source to enter it again.",
              );
            return readLimitSource({ kind, url }, token, signal);
          })();
          const reading = await answer.catch((error) => ({
            error: error instanceof SourceError ? error.message : "It could not be read.",
          }));
          return { id, kind, label, checkedAt: Date.now(), ...reading };
        }),
      ),
  };
}
