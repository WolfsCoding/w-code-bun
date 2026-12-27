import type { Database } from "bun:sqlite";
import {
  gatewayOrigin,
  sourceProblem,
  type CloudSource,
  type SourceDraft,
  type SourceMethods,
} from "@w-code/devices";
import { checkAccount, machineGateway } from "@w-code/devices/accounts";
import type { Devices } from "@w-code/devices/host";
import type { McpSecrets } from "./mcp/mcp";

type Record = SourceDraft & { id: string; secret?: string };
type Methods = {
  [K in keyof SourceMethods]: (
    ...args: Parameters<SourceMethods[K]>
  ) => Promise<ReturnType<SourceMethods[K]>>;
};

// Only credential-store keys appear in the database. A saved Simlock credential
// is bound to the gateway origin where the user entered it, even for a test.
export function deviceSources(
  db: Database,
  devices: Devices,
  secrets: McpSecrets,
  resolve: (token: string) => Promise<string>,
  rootOf: (thread: string) => string | undefined,
  locked: () => boolean,
): Methods {
  db.run("CREATE TABLE IF NOT EXISTS deviceSources(id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const rows = db.query<{ data: string }, []>("SELECT data FROM deviceSources ORDER BY rowid");
  const records = () => rows.all().map(({ data }): Record => JSON.parse(data));
  const summary = ({ secret, ...source }: Record): CloudSource => ({ ...source, hasToken: !!secret });
  const list = () => records().map(summary);
  const read = async (secret?: string) => {
    if (!secret) return "";
    const token = await secrets(secret).get();
    if (!token) throw Error("The credential store has no token for this device host.");
    return resolve(token);
  };
  const publish = (restart?: string) =>
    devices.setSources(
      records().map((source) => ({
        source: summary(source),
        token: () => read(source.secret),
        rootOf,
      })),
      restart,
    );
  publish();
  function find(id: string) {
    const record = records().find((item) => item.id === id);
    if (!record) throw Error("This device host no longer exists.");
    return record;
  }
  function check(draft: SourceDraft, id?: string, token?: string) {
    const problem = sourceProblem(draft);
    if (problem) throw Error(problem);
    if (
      token != null &&
      (typeof token !== "string" || token.length > 4096 || /[\0-\x1f\x7f]/.test(token))
    )
      throw Error("Invalid token.");
    const before = id == null ? undefined : find(id);
    if (before && before.kind !== draft.kind) throw Error("The device host has changed.");
    if (
      before?.secret &&
      token == null &&
      before.kind === "simlock" &&
      draft.kind === "simlock" &&
      gatewayOrigin(before.gatewayUrl) !== gatewayOrigin(draft.gatewayUrl)
    )
      throw Error("Enter or clear the agent token for the new gateway.");
    return before;
  }
  const forget = (key?: string) =>
    key
      ? secrets(key)
          .delete()
          .catch(() => {})
      : undefined;
  const writable = () => {
    if (locked()) throw Error("Device sources are managed by your organization.");
  };
  return {
    async deviceSources() {
      return { sources: list(), gatewayUrl: machineGateway() };
    },
    async checkDeviceSource(draft, id, token) {
      const before = check(draft, id, token);
      return checkAccount(
        draft,
        token == null ? await read(before?.secret) : await resolve(token.trim()),
      );
    },
    async saveDeviceSource(draft, id, token, newId) {
      writable();
      const before = check(draft, id, token);
      const replacement = token?.trim();
      const secret =
        token == null ? before?.secret : replacement ? "device-" + crypto.randomUUID() : undefined;
      if (newId != null && (typeof newId !== "string" || !/^cloud:[a-f0-9-]{36}$/.test(newId)))
        throw Error("Invalid device host id.");
      const key = before?.id ?? newId ?? "cloud:" + crypto.randomUUID();
      const name = draft.name.trim();
      const source: Record =
        draft.kind === "expo"
          ? {
              id: key,
              secret,
              name,
              kind: "expo",
              appId: draft.appId,
              maxSessionMinutes: draft.maxSessionMinutes,
              idleMinutes: draft.idleMinutes,
              maxConcurrentSessions: draft.maxConcurrentSessions,
            }
          : {
              id: key,
              secret,
              name,
              kind: "simlock",
              gatewayUrl: gatewayOrigin(draft.gatewayUrl)!,
              maxLeaseMinutes: draft.maxLeaseMinutes,
              maxLeases: draft.maxLeases,
            };
      if (replacement && secret) await secrets(secret).set(replacement);
      try {
        if (!before && records().some((item) => item.id === key))
          throw Error("This device host already exists.");
        if (before && JSON.stringify(find(key)) !== JSON.stringify(before))
          throw Error("The device host has changed.");
        db.run(
          "INSERT INTO deviceSources VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
          [key, JSON.stringify(source)],
        );
      } catch (error) {
        if (secret !== before?.secret) await forget(secret);
        throw error;
      }
      publish(key);
      if (before?.secret !== secret) await forget(before?.secret);
      return list();
    },
    async removeDeviceSource(id) {
      writable();
      const before = find(id);
      db.run("DELETE FROM deviceSources WHERE id=?", [before.id]);
      publish();
      await forget(before.secret);
      return list();
    },
  };
}
