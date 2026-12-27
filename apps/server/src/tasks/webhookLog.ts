import type { Database } from "bun:sqlite";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { WebhookDelivery, WebhookOutcome } from "@w-code/tasks";
import type { WebhookSignature } from "@w-code/tasks/schedule";
import {
  redact,
  retainedRequest,
  fillPrompt,
  fillKey,
  type WebhookRequest,
} from "@w-code/tasks/template";

export const maxLoggedBody = 64 * 1024;
const KEPT = 30;
const REMEMBERED = 7 * 86400000;

/** Whether a request carries the HMAC-SHA256 of its raw body, made with `secret`. */
export function signed(
  { header, encoding, prefix }: WebhookSignature,
  secret: string,
  headers: Record<string, string>,
  body: Uint8Array,
) {
  const value = new Map(Object.entries(headers)).get(header.toLowerCase())?.trim();
  if (!value?.toLowerCase().startsWith(prefix.toLowerCase())) return false;
  const sent = Buffer.from(value.slice(prefix.length), encoding);
  const real = createHmac("sha256", secret).update(body).digest();
  return sent.length === real.length && timingSafeEqual(sent, real);
}

const hideQuery = (query: string) =>
  query &&
  new URLSearchParams(
    [...new URLSearchParams("?" + query)].map(([name, value]) => [name, redact(name, value)]),
  ).toString();
function shorten(body: string) {
  const bytes = Buffer.from(body);
  return bytes.length > maxLoggedBody
    ? new TextDecoder().decode(bytes.subarray(0, maxLoggedBody), { stream: true })
    : body;
}

type Row = Omit<WebhookDelivery, "thread"> & { thread: string | null };
type Details = Row & { preview: string | null; query: string; headers: string; body: string };
/** The latest requests to the webhooks of tasks, and the ones that must not start a second run. */
export function webhookLog(db: Database, now: () => number) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhookDeliveries(
      id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, received INTEGER NOT NULL,
      outcome TEXT NOT NULL, message TEXT NOT NULL, run INTEGER, query TEXT NOT NULL,
      headers TEXT NOT NULL, body TEXT NOT NULL, bytes INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS settleWebhookDelivery AFTER UPDATE OF outcome ON scheduledRuns
      WHEN OLD.outcome='waiting' AND NEW.outcome<>'waiting' AND NEW.hook=1
      BEGIN
        UPDATE webhookDeliveries SET outcome=CASE WHEN NEW.outcome='skipped' THEN 'refused' ELSE 'accepted' END,
          message=coalesce(NEW.reason,'Accepted.') WHERE run=NEW.id AND outcome='pending';
      END;
    CREATE INDEX IF NOT EXISTS webhookDeliveriesOf ON webhookDeliveries(task,id);
    CREATE TABLE IF NOT EXISTS webhookKeys(
      task TEXT NOT NULL, key TEXT NOT NULL, received INTEGER NOT NULL, run INTEGER NOT NULL,
      PRIMARY KEY(task,key));
  `);
  if (
    !db
      .query("PRAGMA table_info(webhookDeliveries)")
      .all()
      .some((column) => (column as { name: string }).name === "preview")
  )
    db.exec("ALTER TABLE webhookDeliveries ADD COLUMN preview TEXT");
  const add = db.query(
    `INSERT INTO webhookDeliveries(task,received,outcome,message,run,query,headers,body,bytes,preview)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
  );
  // Requests that started nothing do not push out the ones that did.
  const trim = db.query(
    `DELETE FROM webhookDeliveries WHERE task=?1 AND (run IS NULL)=?2 AND id NOT IN
      (SELECT id FROM webhookDeliveries WHERE task=?1 AND (run IS NULL)=?2 ORDER BY id DESC LIMIT ${KEPT})`,
  );
  const summary = `d.id,d.received,d.outcome,d.message,d.bytes,
    (SELECT thread FROM scheduledRuns WHERE id=d.run) AS thread`;
  const of = db.query<Row, [string]>(
    `SELECT ${summary} FROM webhookDeliveries d WHERE d.task=? ORDER BY d.id DESC`,
  );
  const one = db.query<Details, [number]>(
    `SELECT ${summary},d.query,d.headers,d.body,d.preview FROM webhookDeliveries d WHERE d.id=?`,
  );
  // A run that never started leaves its key free, so the sender can deliver the request again.
  const seen = db.query(
    `SELECT 1 FROM webhookKeys k WHERE task=? AND key=? AND received>? AND NOT EXISTS
      (SELECT 1 FROM scheduledRuns WHERE id=k.run AND outcome='skipped')`,
  );
  const claim = db.query("INSERT OR REPLACE INTO webhookKeys VALUES(?,?,?,?)");
  const expire = db.query("DELETE FROM webhookKeys WHERE received<=?");
  const hash = (template: string | undefined, request: WebhookRequest) => {
    const key = template && fillKey(template, request);
    return key && createHash("sha256").update(key).digest("base64url");
  };
  const short = ({ thread, ...row }: Row): WebhookDelivery => ({ ...row, ...(thread && { thread }) });
  return {
    hash,
    // Label a preview as sent only if it matches the actual turn, including the framing tag.
    // A redacted, truncated or superseded delivery stays a preview.
    sent(run: number, prompt: string) {
      db.run(
        `UPDATE webhookDeliveries SET preview=json_set(preview,'$.promptSent',json('true'))
        WHERE id=(SELECT max(id) FROM webhookDeliveries WHERE run=?) AND json_extract(preview,'$.promptPreview')=?`,
        [run, prompt],
      );
    },
    note(
      task: string,
      { headers, query, body, frameId }: WebhookRequest,
      outcome: WebhookOutcome,
      message: string,
      signatureHeader?: string,
      run?: number,
      prompt?: string,
    ) {
      const kept = Object.entries(headers).map(
        ([name, value]) =>
          [
            name,
            name.toLowerCase() === signatureHeader?.toLowerCase() ? "[redacted]" : redact(name, value),
          ] as const,
      );
      // Preview only the fields the delivery log may show. Never store a second copy of raw credentials.
      const request = { headers: Object.fromEntries(kept), query: hideQuery(query), body };
      const values = prompt ? retainedRequest(request, [prompt]).values : undefined;
      const preview = {
        ...(signatureHeader && { signatureVerified: outcome !== "unsigned" }),
        ...(prompt &&
          values && {
            promptPreview: shorten(fillPrompt(prompt, { request }, frameId)),
            emptyFields: Object.keys(values).filter((key) => !values[key]),
          }),
      };
      add.run(
        ...([task, now(), outcome, message, run ?? null, request.query] as const),
        ...([
          JSON.stringify(kept),
          shorten(body),
          Buffer.byteLength(body),
          JSON.stringify(preview),
        ] as const),
      );
      trim.run(task, run === undefined ? 1 : 0);
    },
    repeated(task: string, template: string | undefined, request: WebhookRequest) {
      const key = hash(template, request);
      return !!key && !!seen.get(task, key, now() - REMEMBERED);
    },
    /** Keeps later requests with the same key from starting a run. */
    remember(task: string, template: string | undefined, request: WebhookRequest, run: number) {
      const key = hash(template, request);
      expire.run(now() - REMEMBERED);
      if (key) claim.run(task, key, now(), run);
    },
    list: (task: string) => of.all(task).map(short),
    read(id: number) {
      const row = one.get(id);
      if (!row) throw Error("This request is no longer in the list.");
      const { headers, query, body, preview, ...rest } = row;
      return {
        ...short(rest),
        ...(JSON.parse(preview ?? "{}") as Pick<
          import("@w-code/tasks").WebhookDetails,
          "signatureVerified" | "emptyFields" | "promptPreview" | "promptSent"
        >),
        headers: JSON.parse(headers) as [string, string][],
        query,
        body,
      };
    },
    forget(task: string) {
      db.run("DELETE FROM webhookDeliveries WHERE task=?", [task]);
      db.run("DELETE FROM webhookKeys WHERE task=?", [task]);
    },
  };
}
