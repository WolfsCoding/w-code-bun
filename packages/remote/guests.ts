import type { Database } from "bun:sqlite";
import type { Message } from "../protocol";
import { saidDuring } from "../protocol/sent";
import { smallJson } from "./gateway";
import { hashOf, newSecret, Refused, tries } from "./store";
import type { GuestAction, GuestLink, GuestThread } from "./types";

const MAX_HOURS = 7 * 24;
const MAX_LINKS = 20;
const MAX_PROPOSED = 3;
const MAX_TEXT = 4000;

type Deps = {
  /** The thread as it is now, a running turn included. Undefined once it is gone or archived. */
  thread: (id: string) => { title: string; messages: Message[]; running: boolean } | undefined;
  title: (id: string) => string | undefined;
  /** The owner's pages ask for the links again. */
  changed: () => void;
  now?: () => number;
};
type Row = {
  id: string;
  thread: string;
  created: number;
  expires: number;
  joined: number;
  messages: number;
  proposed: string;
};
type View = Omit<GuestThread, "version">;

/** Text to show and maybe send later, without characters that hide some of it. */
const visible = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/[^\P{Cc}\n\t]|[^\P{Cf}\u200d]/gu, "")
    .trim();

/**
 * Links that show one thread to one browser. Nothing here takes or gives a device session, and a
 * guest's session is worth nothing outside the three routes in `answer`.
 */
export function guestLinks(db: Database, { thread, title, changed, now = Date.now }: Deps) {
  // `secret` is the link's until someone opens it, and the session's from then on.
  db.exec(`CREATE TABLE IF NOT EXISTS remoteGuests(
    id TEXT PRIMARY KEY, thread TEXT NOT NULL UNIQUE, secret TEXT NOT NULL UNIQUE,
    created INTEGER NOT NULL, expires INTEGER NOT NULL, joined INTEGER NOT NULL DEFAULT 0,
    messages INTEGER NOT NULL, proposed TEXT NOT NULL DEFAULT '[]')`);
  const columns = "id,thread,created,expires,joined,messages,proposed";
  const all = db.query<Row, []>(`SELECT ${columns} FROM remoteGuests ORDER BY created DESC,rowid DESC`);
  const bySecret = db.query<Row, [string, number, number]>(
    `SELECT ${columns} FROM remoteGuests WHERE secret=? AND joined=? AND expires>?`,
  );
  const insert = db.query(
    "INSERT INTO remoteGuests(id,thread,secret,created,expires,messages) VALUES(?,?,?,?,?,?)",
  );
  const join = db.query("UPDATE remoteGuests SET secret=?,joined=1 WHERE id=?");
  const propose = db.query("UPDATE remoteGuests SET proposed=? WHERE id=?");
  const drop = db.query("DELETE FROM remoteGuests WHERE id=?");
  const dropThread = db.query("DELETE FROM remoteGuests WHERE thread=?");
  const limit = tries(now);
  const shown = new Map<string, { at: number; version: string; view: View }>();
  const ended = () => new Refused(401, "This link has ended. Ask for a new one.");

  function links(): GuestLink[] {
    db.run("DELETE FROM remoteGuests WHERE expires<=?", [now()]);
    return all.all().map(({ joined, messages, proposed, ...row }) => ({
      ...row,
      title: title(row.thread) ?? "",
      joined: !!joined,
      messages: !!messages,
      proposed: JSON.parse(proposed),
    }));
  }
  function view(row: Row) {
    // However often a guest asks, the thread is read twice a second at most.
    const last = shown.get(row.id);
    if (last && now() - last.at < 500) return last;
    const found = thread(row.thread);
    if (!found) {
      drop.run(row.id);
      shown.delete(row.id);
      throw ended();
    }
    const view: View = {
      title: found.title,
      running: found.running,
      expires: row.expires,
      mayAsk: !!row.messages,
      asked: (JSON.parse(row.proposed) as GuestLink["proposed"]).map((item) => item.text),
      // Named field by field, so nothing new in a message reaches a guest by itself.
      messages: found.messages.map(({ role, text, workMessages, steps }) => {
        if (role === "error") return { role, text: "" };
        const said = saidDuring({ steps, workMessages });
        return {
          role,
          text,
          ...(said.length
            ? {
                progress: said.map(({ text, steer }) => ({
                  text,
                  ...(steer ? { steer } : {}),
                })),
              }
            : {}),
          ...(steps?.length ? { steps: steps.length } : {}),
        };
      }),
    };
    const version = Bun.hash(JSON.stringify(view)).toString(36);
    const next = { at: now(), version, view };
    shown.set(row.id, next);
    return next;
  }
  async function answer(request: Request, path: string, who: string) {
    if (path === "/guest/join") {
      limit.check(who);
      const { secret } = await smallJson(request);
      const row = typeof secret === "string" && bySecret.get(hashOf(secret), 0, now());
      if (!row) {
        limit.fail(who);
        throw new Refused(401, "This link has ended, or someone already opened it. Ask for a new one.");
      }
      const token = newSecret();
      join.run(hashOf(token), row.id);
      changed();
      return Response.json({ token });
    }
    const token = /^Bearer (.{1,128})$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const row = token && bySecret.get(hashOf(token), 1, now());
    if (!row) throw ended();
    if (path === "/guest/thread") {
      const { seen } = await smallJson(request);
      const { version, view: current } = view(row);
      return Response.json(seen === version ? { version } : { version, ...current });
    }
    if (path === "/guest/message") {
      if (!row.messages) throw new Refused(403, "This link is for reading only.");
      // Four bytes a character, and the rest for JSON.
      const { text } = await smallJson(request, MAX_TEXT * 4 + 1000);
      const clean = typeof text === "string" ? visible(text) : "";
      if (!clean || clean.length > MAX_TEXT)
        throw new Refused(403, `Write up to ${MAX_TEXT} characters.`);
      // Read again: the body took time, and the link may have ended or another message arrived.
      const fresh = bySecret.get(hashOf(token), 1, now());
      if (!fresh) throw ended();
      const proposed: GuestLink["proposed"] = JSON.parse(fresh.proposed);
      if (proposed.length >= MAX_PROPOSED)
        throw new Refused(429, "Your earlier messages wait for an answer first.");
      proposed.push({ id: crypto.randomUUID(), text: clean, at: now() });
      propose.run(JSON.stringify(proposed), row.id);
      shown.delete(row.id);
      changed();
      return Response.json(true);
    }
    return new Response(null, { status: 404 });
  }

  return {
    links,
    /** Answers a guest, or nothing when the path is not a guest's. */
    answer: (request: Request, path: string, who: string) =>
      path.startsWith("/guest/") ? answer(request, path, who) : undefined,
    /** What the owner does. Returns the secret of a new link. */
    act(action: GuestAction): string | undefined {
      switch (action?.type) {
        case "list":
          return;
        case "share": {
          const hours = Number(action.hours);
          if (!(hours > 0 && hours <= MAX_HOURS)) throw Error("A link lasts up to seven days.");
          if (typeof action.thread !== "string" || !thread(action.thread))
            throw Error("This thread is not saved yet, or it is archived.");
          // A new link for a thread ends the one before it.
          dropThread.run(action.thread);
          if (links().length >= MAX_LINKS) throw Error("Too many guest links. Stop sharing one first.");
          const secret = newSecret();
          const expires = now() + hours * 3600_000;
          const allowed = action.messages === true ? 1 : 0;
          insert.run(crypto.randomUUID(), action.thread, hashOf(secret), now(), expires, allowed);
          changed();
          return secret;
        }
        case "stop":
          drop.run(String(action.id));
          shown.delete(String(action.id));
          changed();
          return;
        case "answer": {
          const link = links().find((link) => link.id === action.id);
          if (!link) return;
          const rest = link.proposed.filter((item) => item.id !== action.message);
          propose.run(JSON.stringify(rest), link.id);
          shown.delete(link.id);
          changed();
          return;
        }
        default:
          throw Error("Unknown request");
      }
    },
  };
}
