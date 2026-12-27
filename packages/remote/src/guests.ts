import { Context, Effect, Layer } from "effect";
import type { Database } from "bun:sqlite";
import type { Message } from "@w-code/contracts";
import { saidDuring } from "@w-code/contracts/sent";
import { stepCountOf } from "@w-code/contracts/transcript";
import { smallJson } from "./gateway";
import { guestFiles, guestForm } from "./guestFiles";
import { guestFileLimits } from "./guestLimits";
import { attempt, waitFor, hashOf, newSecret, Refused, tries } from "./store";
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
  /** Gets the files that wait. */
  folder: string;
  now?: () => number;
  enabled?: () => boolean;
};
type Row = {
  id: string;
  thread: string;
  created: number;
  expires: number;
  joined: number;
  messages: number;
  files: number;
  proposed: string;
};
type View = Omit<GuestThread, "version">;
const proposedOf = (row: Row) => JSON.parse(row.proposed) as GuestLink["proposed"];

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
function makeGuests(db: Database, { thread, title, changed, folder, now = Date.now, enabled = () => true }: Deps) {
  // `secret` is the link's until someone opens it, and the session's from then on.
  db.exec(`CREATE TABLE IF NOT EXISTS remoteGuests(
    id TEXT PRIMARY KEY, thread TEXT NOT NULL UNIQUE, secret TEXT NOT NULL UNIQUE,
    created INTEGER NOT NULL, expires INTEGER NOT NULL, joined INTEGER NOT NULL DEFAULT 0,
    messages INTEGER NOT NULL, proposed TEXT NOT NULL DEFAULT '[]', files INTEGER NOT NULL DEFAULT 0)`);
  const known = db.query<{ name: string }, []>("PRAGMA table_info(remoteGuests)").all();
  if (!known.some(({ name }) => name === "files"))
    db.run("ALTER TABLE remoteGuests ADD COLUMN files INTEGER NOT NULL DEFAULT 0");
  const columns = "id,thread,created,expires,joined,messages,files,proposed";
  const all = db.query<Row, []>(`SELECT ${columns} FROM remoteGuests ORDER BY created DESC,rowid DESC`);
  const bySecret = db.query<Row, [string, number, number]>(
    `SELECT ${columns} FROM remoteGuests WHERE secret=? AND joined=? AND expires>?`,
  );
  const insert = db.query(
    "INSERT INTO remoteGuests(id,thread,secret,created,expires,messages,files) VALUES(?,?,?,?,?,?,?)",
  );
  const join = db.query("UPDATE remoteGuests SET secret=?,joined=1 WHERE id=?");
  const propose = db.query("UPDATE remoteGuests SET proposed=? WHERE id=?");
  const drop = db.query("DELETE FROM remoteGuests WHERE id=?");
  const dropThread = db.query("DELETE FROM remoteGuests WHERE thread=?");
  const limit = tries(now);
  const shown = new Map<string, { at: number; version: string; view: View }>();
  const files = guestFiles(folder);
  const waiting = () => all.all().flatMap((row) => proposedOf(row).flatMap((item) => item.files ?? []));
  /** Deletes what no waiting message names any more. */
  const tidy = () => files.keep(new Set(waiting().map(({ id }) => id)));
  /** Links whose message is on its way, so a guest cannot fill the memory with many at once. */
  const sending = new Set<string>();
  const ended = () => new Refused(401, "This link has ended. Ask for a new one.");

  function links(): GuestLink[] {
    if (db.run("DELETE FROM remoteGuests WHERE expires<=?", [now()]).changes) tidy();
    return all.all().map(({ joined, messages, files, proposed, ...row }) => ({
      ...row,
      title: title(row.thread) ?? "",
      joined: !!joined,
      messages: !!messages,
      files: !!files,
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
      tidy();
      shown.delete(row.id);
      throw ended();
    }
    const view: View = {
      title: found.title,
      running: found.running,
      expires: row.expires,
      mayAsk: !!row.messages,
      mayAttach: !!row.files,
      asked: proposedOf(row).map(({ text, files = [] }) => ({
        text,
        files: files.map(({ name }) => name),
      })),
      // Named field by field, so nothing new in a message reaches a guest by itself.
      messages: found.messages.map((message) => {
        const { role, text } = message;
        if (role === "error") return { role, text: "" };
        const said = saidDuring(message);
        const steps = stepCountOf(message);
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
          ...(steps ? { steps } : {}),
        };
      }),
    };
    const version = Bun.hash(JSON.stringify(view)).toString(36);
    const next = { at: now(), version, view };
    shown.set(row.id, next);
    return next;
  }
  function message(request: Request, { id, files }: Row) {
    if (!request.headers.get("content-type")?.startsWith("multipart/form-data"))
      return waitFor(() => smallJson(request, MAX_TEXT * 4 + 1000)).pipe(
        Effect.map(({ text }) => ({ text, files: [] })),
      );
    return Effect.acquireUseRelease(
      attempt(() => {
        if (!files) throw new Refused(403, "This link takes no files.");
        if (sending.has(id)) throw new Refused(429, "Wait until your last message arrived.");
        sending.add(id);
      }),
      () => waitFor(() => guestForm(request)),
      () =>
        Effect.sync(() => {
          sending.delete(id);
        }),
    );
  }
  const answer = Effect.fn("GuestShare.answer")(function* (request: Request, path: string, who: string) {
    if (path === "/guest/join") {
      yield* attempt(() => limit.check(who));
      const { secret } = yield* waitFor(() => smallJson(request));
      return yield* attempt(() => {
        const row = typeof secret === "string" && bySecret.get(hashOf(secret), 0, now());
        if (!row) {
          limit.fail(who);
          throw new Refused(
            401,
            "This link has ended, or someone already opened it. Ask for a new one.",
          );
        }
        const token = newSecret();
        join.run(hashOf(token), row.id);
        changed();
        return Response.json({ token });
      });
    }
    const token = /^Bearer (.{1,128})$/.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!token) return yield* Effect.fail(ended());
    const row = yield* attempt(() => bySecret.get(hashOf(token), 1, now()));
    if (!row) return yield* Effect.fail(ended());
    if (path === "/guest/thread") {
      const { seen } = yield* waitFor(() => smallJson(request));
      const { version, view: current } = yield* attempt(() => view(row));
      return Response.json(seen === version ? { version } : { version, ...current });
    }
    if (path === "/guest/message") {
      if (!row.messages) return yield* Effect.fail(new Refused(403, "This link is for reading only."));
      const { text, files: sent } = yield* message(request, row);
      return yield* attempt(() => {
        const clean = typeof text === "string" ? visible(text) : "";
        if ((!clean && !sent.length) || clean.length > MAX_TEXT)
          throw new Refused(403, `Write up to ${MAX_TEXT} characters.`);
        // Read again: the body took time, and the link may have ended or another message arrived.
        const fresh = bySecret.get(hashOf(token), 1, now());
        if (!fresh) throw ended();
        const proposed = proposedOf(fresh);
        if (proposed.length >= MAX_PROPOSED)
          throw new Refused(429, "Your earlier messages wait for an answer first.");
        const size = [...proposed.flatMap((item) => item.files ?? []), ...sent].reduce(
          (sum, file) => sum + file.size,
          0,
        );
        if (size > guestFileLimits.waiting)
          throw new Refused(429, "Your earlier files wait for an answer first.");
        const kept = files.write(sent);
        proposed.push({
          id: crypto.randomUUID(),
          text: clean,
          at: now(),
          ...(kept.length && { files: kept }),
        });
        propose.run(JSON.stringify(proposed), row.id);
        shown.delete(row.id);
        changed();
        return Response.json(true);
      });
    }
    return new Response(null, { status: 404 });
  });

  function stopAll() {
    db.run("DELETE FROM remoteGuests");
    shown.clear();
    tidy();
    changed();
  }
  if (!enabled()) db.run("DELETE FROM remoteGuests");
  tidy();
  return {
    stopAll,
    links,
    /** The bytes of a file that waits. */
    file(id: unknown) {
      if (!waiting().some((file) => file.id === id)) throw Error("This file is gone.");
      return files.read(id as string);
    },
    answer,
    /** What the owner does. Returns the secret of a new link. */
    act(action: GuestAction): string | undefined {
      switch (action?.type) {
        case "list":
          return;
        case "share": {
          if (!enabled()) throw Error("Turn on Guest links in Settings → Labs first.");
          const hours = Number(action.hours);
          if (!(hours > 0 && hours <= MAX_HOURS)) throw Error("A link lasts up to seven days.");
          if (typeof action.thread !== "string" || !thread(action.thread))
            throw Error("This thread is not saved yet, or it is archived.");
          // A new link for a thread ends the one before it.
          dropThread.run(action.thread);
          if (links().length >= MAX_LINKS) throw Error("Too many guest links. Stop sharing one first.");
          const secret = newSecret();
          const expires = now() + hours * 3600_000;
          const allowed = action.messages === true;
          const attach = allowed && action.files === true;
          insert.run(
            crypto.randomUUID(),
            action.thread,
            hashOf(secret),
            now(),
            expires,
            Number(allowed),
            Number(attach),
          );
          tidy();
          changed();
          return secret;
        }
        case "stop":
          drop.run(String(action.id));
          tidy();
          shown.delete(String(action.id));
          changed();
          return;
        case "answer": {
          const link = links().find((link) => link.id === action.id);
          if (!link) return;
          const rest = link.proposed.filter((item) => item.id !== action.message);
          propose.run(JSON.stringify(rest), link.id);
          tidy();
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

export class GuestShare extends Context.Service<GuestShare, ReturnType<typeof makeGuests>>()(
  "@w-code/remote/GuestShare",
) {
  static layer(db: Database, deps: Deps) {
    return Layer.effect(
      GuestShare,
      attempt(() => makeGuests(db, deps)),
    );
  }
}

export function guestLinks(db: Database, deps: Deps) {
  const guests = makeGuests(db, deps);
  return {
    ...guests,
    answer: (request: Request, path: string, who: string) =>
      path.startsWith("/guest/") ? Effect.runPromise(guests.answer(request, path, who)) : undefined,
  };
}
