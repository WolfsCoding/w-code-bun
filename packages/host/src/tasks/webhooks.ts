import type { Database } from "bun:sqlite";
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { TaskWebhook } from "@w-code/tasks";
import type { WebhookSignature } from "@w-code/tasks/schedule";
import type { WebhookRequest } from "@w-code/tasks/template";
import type { McpSecrets } from "../mcp/mcp";
import { signed } from "./webhookLog";

export type Answer = { status: number; message: string; retryAfter?: number };
export const maxWebhookBody = 1024 * 1024;
export const maxPerMinute = 60;
const maxSigningSecret = 1000;

const answer = ({ status, message, retryAfter }: Answer, headers: Record<string, string> = {}) =>
  Response.json(
    { message },
    {
      status,
      headers: { ...headers, ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) },
    },
  );
/** The body, or undefined when it is longer than allowed. */
async function readBody(request: Request) {
  if (Number(request.headers.get("content-length")) > maxWebhookBody) return;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > maxWebhookBody) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The webhook addresses of tasks and the listener that takes their requests. It is apart from the
 * workbench's own server, on loopback, and open only while a task has a webhook.
 * `deliver` gets a request once its secret, rate and size were checked, with what is wrong with its
 * signature if the task asks for one. Signing secrets are in the credential store, under a random
 * name that the table keeps.
 */
export function webhooks(
  db: Database,
  now: () => number,
  secrets: McpSecrets,
  signatureOf: (task: string) => WebhookSignature | undefined,
  deliver: (task: string, request: WebhookRequest, unsigned?: string) => Answer,
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS taskWebhooks(task TEXT PRIMARY KEY, secret TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS webhookPort(
      id INTEGER PRIMARY KEY CHECK(id=1), port INTEGER NOT NULL);
  `);
  if (!db.query("SELECT 1 FROM pragma_table_info('taskWebhooks') WHERE name='signing'").get())
    db.exec("ALTER TABLE taskWebhooks ADD COLUMN signing TEXT");
  type Row = { task: string; secret: string; signing: string | null };
  const rows = db.query<Row, []>("SELECT * FROM taskWebhooks");
  const row = db.query<Row, [string]>("SELECT * FROM taskWebhooks WHERE task=?");
  const save = db.query(
    "INSERT INTO taskWebhooks(task,secret) VALUES(?1,?2) ON CONFLICT(task) DO UPDATE SET secret=?2",
  );
  const saveSigning = db.query("UPDATE taskWebhooks SET signing=? WHERE task=?");
  const drop = db.query("DELETE FROM taskWebhooks WHERE task=?");
  const portRow = db.query<{ port: number }, []>("SELECT port FROM webhookPort");
  const renew = (task: string) => save.run(task, randomBytes(32).toString("base64url"));
  const windows = new Map<string, { since: number; count: number }>();
  const signing = (key: string) => secrets("webhook-" + key);
  const forget = (key?: string | null) =>
    void (
      key &&
      signing(key)
        .delete()
        .catch(() => {})
    );
  /** What is wrong with the signature of a request. */
  async function unsigned(task: string, headers: Record<string, string>, body: Uint8Array) {
    const signature = signatureOf(task);
    if (!signature) return;
    const key = row.get(task)?.signing;
    const secret = key
      ? await signing(key)
          .get()
          .catch(() => null)
      : null;
    if (!secret) return "The signing secret of this task is gone. Enter it again.";
    return signed(signature, secret, headers, body) ? undefined : "The signature is missing or wrong.";
  }

  /** Answers one request, wherever it came from. The secret in its path is what lets it in. */
  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const [, root, task, secret, ...rest] = url.pathname.split("/");
    const known = root === "hooks" && task && secret && !rest.length ? row.get(task)?.secret : undefined;
    if (!known || !same(known, secret)) return answer({ status: 404, message: "Not found." });
    if (request.method !== "POST")
      return answer({ status: 405, message: "Send a POST request." }, { Allow: "POST" });
    const time = now();
    let window = windows.get(task);
    if (!window || time - window.since >= 60000 || time < window.since)
      windows.set(task, (window = { since: time, count: 0 }));
    if (++window.count > maxPerMinute)
      return answer({
        status: 429,
        message: "Too many requests.",
        retryAfter: Math.ceil((window.since + 60000 - time) / 1000),
      });
    const body = await readBody(request);
    if (body === undefined) return answer({ status: 413, message: "The body is longer than 1 MiB." });
    const headers = Object.fromEntries(request.headers);
    const problem = await unsigned(task, headers, body);
    // The secret can be replaced while a slow body arrives.
    if (row.get(task)?.secret !== known) return answer({ status: 404, message: "Not found." });
    const text = new TextDecoder().decode(body);
    return answer(deliver(task, { headers, query: url.search.slice(1), body: text }, problem));
  }

  let server: ReturnType<typeof Bun.serve> | undefined;
  let note: string | undefined;
  function listen() {
    const saved = portRow.get()?.port;
    // Below the ports systems hand out on their own, so the address is still free next time.
    const pick = () => randomInt(20000, 30000);
    for (const port of [saved ?? pick(), pick(), pick(), pick()])
      try {
        server = Bun.serve({
          hostname: "127.0.0.1",
          port,
          maxRequestBodySize: maxWebhookBody,
          fetch: handle,
        });
        break;
      } catch {}
    if (!server) return;
    if (saved === undefined) db.run("INSERT INTO webhookPort VALUES(1,?)", [server.port!]);
    note =
      saved === undefined || saved === server.port
        ? undefined
        : `Another program uses port ${saved}, so this address only works until W Code restarts.`;
  }
  return {
    handle,
    /** Gives these tasks a webhook, and takes it from all others. */
    sync(tasks: string[]) {
      const had = new Map(rows.all().map((item) => [item.task, item.signing]));
      for (const task of tasks) if (!had.delete(task)) renew(task);
      for (const [task, key] of had) {
        drop.run(task);
        windows.delete(task);
        forget(key);
      }
      if (tasks.length && !server) listen();
      if (!tasks.length) this.close();
    },
    signs: (task: string) => !!row.get(task)?.signing,
    /** Puts a signing secret into the credential store. Returns what `sign` gives to a task. */
    async keep(secret: unknown) {
      const value = typeof secret === "string" ? secret.trim() : "";
      if (!value || value.length > maxSigningSecret) throw Error("Enter the signing secret.");
      const key = crypto.randomUUID();
      await signing(key).set(value);
      return key;
    },
    /** Gives a task the signing secret kept as `key` in place of the one it had, or none. */
    sign(task: string, key: string | null) {
      forget(row.get(task)?.signing);
      saveSigning.run(key, task);
    },
    /** Where senders reach a task. An address from outside this computer would be made here. */
    address(task: string, replace = false): TaskWebhook {
      if (!row.get(task)) throw Error("This task has no webhook.");
      if (!server) listen();
      if (!server) throw Error("W Code could not open a port for webhooks.");
      if (replace) renew(task);
      const url = `http://127.0.0.1:${server.port}/hooks/${task}/${row.get(task)!.secret}`;
      return { url, ...(note && { note }) };
    },
    close() {
      void server?.stop();
      server = undefined;
    },
  };
}
