import type { Database } from "bun:sqlite";
import {
  readLimitSource,
  SourceError,
  sourceUrl,
  type LimitSourceKind,
  type SourceReading,
} from "../../agents/limitSources";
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
  if (kind === "hub" && !token) throw Error("A hub needs its management key.");
  return { kind, label: label.trim(), url: url.trim(), token };
}

/** The quota sources the user added. Their tokens are in the credential store only. */
export function limitSources(db: Database, secrets: McpSecrets, signal: AbortSignal) {
  db.run("CREATE TABLE IF NOT EXISTS limitSources(id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const rows = db.query<{ data: string }, []>("SELECT data FROM limitSources ORDER BY rowid");
  const insert = db.query("INSERT INTO limitSources VALUES (?,?)");
  const drop = db.query("DELETE FROM limitSources WHERE id=?");
  const stored = () => rows.all().map((row): Stored => JSON.parse(row.data));
  const list = () =>
    stored().map(({ secret, ...source }): LimitSource => ({ ...source, token: secret !== undefined }));
  return {
    list,
    async add(input: unknown) {
      const { token, ...source } = checked(input);
      if (stored().length >= MOST) throw Error(`You can add up to ${MOST} quota sources.`);
      const label = source.label || sourceUrl(source.url, source.kind)!.host;
      const secret = token ? "limits-" + crypto.randomUUID() : undefined;
      if (secret)
        await secrets(secret)
          .set(token)
          .catch(() => {
            throw Error("The credential store of this computer did not take the token.");
          });
      const id = crypto.randomUUID();
      insert.run(id, JSON.stringify({ ...source, id, label, secret } satisfies Stored));
      return list();
    },
    async remove(id: unknown) {
      const source = stored().find((item) => item.id === id);
      if (!source) throw Error("This quota source no longer exists.");
      drop.run(source.id);
      // Without its row a leftover entry is unreachable, so a failed delete changes nothing.
      if (source.secret)
        await secrets(source.secret)
          .delete()
          .catch(() => {});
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
                "Its token is not in this computer's credential store. Add it again.",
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
