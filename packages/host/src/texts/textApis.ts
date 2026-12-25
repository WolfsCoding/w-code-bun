import type { Database } from "bun:sqlite";
import { sourceUrl } from "@w-code/agents/limitSources";
import {
  completeWithApi,
  generateWithApi,
  listApiModels,
  type TextApiAccess,
  type TextApiKind,
} from "@w-code/agents/textApis";
import { TextError, type TextRequest } from "@w-code/agents/textGeneration";
import { modelPattern, type TextApiId } from "@w-code/preferences";
import type { McpSecrets } from "../mcp/mcp";

/** A model API that writes titles, commit messages and other short texts. Its key never leaves the host. */
export type TextApi = {
  id: TextApiId;
  kind: TextApiKind;
  label: string;
  url: string;
  model: string;
};
export type TextApiInput = Omit<TextApiAccess, "label"> & { label?: string };
type Stored = TextApi & { secret?: string };
const MOST = 20;

function checked(input: unknown): TextApiAccess {
  const { kind, label = "", url, key } = (input ?? {}) as Record<string, unknown>;
  if (
    (kind !== "openai" && kind !== "anthropic") ||
    typeof label !== "string" ||
    label.length > 80 ||
    typeof url !== "string" ||
    url.length > 2000 ||
    typeof key !== "string" ||
    key.length > 4000 ||
    /[^\x21-\x7e]/.test(key)
  )
    throw Error("Invalid text generator");
  const address = sourceUrl(url, "http");
  if (!address) throw Error("Enter an http or https address without a user name.");
  if (kind === "anthropic" && !key) throw Error("Enter an API key.");
  return { kind, label: label.trim() || address.host, url: url.trim(), key };
}
function checkedModel(model: unknown) {
  if (typeof model !== "string" || !modelPattern.test(model.trim())) throw Error("Enter a model ID.");
  return model.trim();
}

/** The text generators the user added. Their keys are in the credential store only. */
export function textApis(db: Database, secrets: McpSecrets, closing: AbortSignal) {
  db.run("CREATE TABLE IF NOT EXISTS textApis(id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const rows = db.query<{ data: string }, []>("SELECT data FROM textApis ORDER BY rowid");
  const insert = db.query("INSERT INTO textApis VALUES (?,?)");
  const change = db.query("UPDATE textApis SET data=? WHERE id=?");
  const drop = db.query("DELETE FROM textApis WHERE id=?");
  const stored = () => rows.all().map((row): Stored => JSON.parse(row.data));
  const list = () => stored().map(({ secret: _, ...api }): TextApi => api);
  function find(id: unknown) {
    const api = stored().find((item) => item.id === id);
    if (!api) throw new TextError("This text generator no longer exists.");
    return api;
  }
  /** The key goes only to the address it was saved for, because an address cannot be changed. */
  async function access({ kind, label, url, secret }: Stored): Promise<TextApiAccess> {
    const key = secret
      ? await secrets(secret)
          .get()
          .catch(() => null)
      : "";
    if (key === null)
      throw new TextError(
        `The key of ${label} is not in this computer's credential store. Add the text generator again.`,
      );
    return { kind, label, url, key };
  }
  const check = (api: TextApiAccess, model: string) =>
    completeWithApi(api, model, "Reply with OK.", { signal: closing, timeout: 60_000 });
  return {
    list,
    has: (id: TextApiId) => stored().some((api) => api.id === id),
    /** The models of a saved generator, or of one that is about to be added. */
    models: async (from: unknown) =>
      listApiModels(typeof from === "string" ? await access(find(from)) : checked(from), closing),
    /** Saves a generator once it has answered. */
    async add(input: unknown, model: unknown) {
      const { key, ...api } = checked(input);
      const chosen = checkedModel(model);
      if (stored().length >= MOST) throw Error(`You can add up to ${MOST} text generators.`);
      await check({ ...api, key }, chosen);
      const secret = key ? "texts-" + crypto.randomUUID() : undefined;
      if (secret)
        await secrets(secret)
          .set(key)
          .catch(() => {
            throw Error("The credential store of this computer did not take the key.");
          });
      const id: TextApiId = `api:${crypto.randomUUID()}`;
      insert.run(id, JSON.stringify({ ...api, id, model: chosen, secret } satisfies Stored));
      return list();
    },
    async setModel(id: unknown, model: unknown) {
      const chosen = checkedModel(model);
      await check(await access(find(id)), chosen);
      const api = find(id);
      change.run(JSON.stringify({ ...api, model: chosen } satisfies Stored), api.id);
      return list();
    },
    async test(id: unknown) {
      const api = find(id);
      await check(await access(api), api.model);
      return true;
    },
    async remove(id: unknown) {
      const api = find(id);
      drop.run(api.id);
      // Without its row a leftover entry is unreachable, so a failed delete changes nothing.
      if (api.secret)
        await secrets(api.secret)
          .delete()
          .catch(() => {});
      return list();
    },
    async write<Key extends string>(
      id: TextApiId,
      request: Omit<TextRequest<Key>, "provider" | "model" | "spent">,
    ) {
      const api = find(id);
      return generateWithApi(await access(api), api.model, request);
    },
  };
}
