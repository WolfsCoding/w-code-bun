import { Context, Data, Effect, Layer } from "effect";
import type { Database } from "bun:sqlite";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import {
  standardScopes,
  type AlertMode,
  type ClientScope,
  type Device,
  type NetworkMode,
  type PairingLink,
} from "./types";

/** Crockford's base 32. Reading back, O counts as 0, and I and L as 1. */
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 12;
export const CODE_LIFETIME = 5 * 60_000;
const IDLE_LIFETIME = 30 * 24 * 3600_000;
const MAX_CODES = 5;
const MAX_DEVICES = 100;

export const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");
export const newSecret = () => randomBytes(32).toString("base64url");
export function newCode() {
  // 32 letters divide a byte evenly, so every letter is as likely as the others.
  const letters = [...randomBytes(CODE_LENGTH)].map((byte) => alphabet[byte & 31]).join("");
  return letters.replace(/(.{4})(?=.)/g, "$1-");
}
export function readCode(text: unknown) {
  if (typeof text !== "string" || text.length > 64) return;
  const code = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return code.length === CODE_LENGTH && [...code].every((letter) => alphabet.includes(letter))
    ? code.replace(/(.{4})(?=.)/g, "$1-")
    : undefined;
}
/** A name another machine sent, safe to show. */
export function cleanName(name: unknown, fallback: string) {
  const text =
    typeof name === "string"
      ? name
          .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
          .trim()
          .slice(0, 80)
      : "";
  return text || fallback;
}

export class Refused extends Error {
  readonly _tag = "Refused";
  constructor(
    readonly status: 401 | 403 | 404 | 429,
    message: string,
  ) {
    super(message);
  }
}

/** Counts failed tries, by who made them and in total. Right and wrong tries are refused alike at the limit. */
export function tries(now: () => number, each = 10, total = 60, span = 60_000) {
  let failed: { who: string; at: number }[] = [];
  return {
    check(who: string) {
      failed = failed.filter((item) => item.at > now() - span);
      if (failed.length >= total || failed.filter((item) => item.who === who).length >= each)
        throw new Refused(429, "Too many tries. Wait a minute and try again.");
    },
    fail(who: string) {
      failed.push({ who, at: now() });
    },
  };
}

export type Settings = {
  network: NetworkMode;
  /** Zero until the gateway first started. It then keeps its port, so paired devices find it again. */
  port: number;
  tailscaleServe?: boolean;
  httpsPort?: number;
  defaultEndpoint?: string;
  relay?: { url: string; key: string };
  inbox?: string;
  requireApproval?: boolean;
  alerts?: AlertMode;
  devServers?: boolean;
  label?: string;
  /** Agents outside W Code. `key` signs the ids of the programs that ask to sign in. */
  outside?: { on: boolean; key: string };
};
type DeviceRow = {
  id: string;
  name: string;
  kind: string;
  created: number;
  seen: number;
  scopes: string | null;
};

export type RemoteStore = ReturnType<typeof remoteStore>;

export class RemoteError extends Data.TaggedError("RemoteError")<{ message: string }> {
  static from(cause: unknown) {
    return cause instanceof Refused || cause instanceof RemoteError
      ? cause
      : new RemoteError({ message: cause instanceof Error ? cause.message : "Bad request" });
  }
}
export const attempt = <A>(run: () => A) => Effect.try({ try: run, catch: RemoteError.from });
export const waitFor = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: RemoteError.from });

/** A single SQLite identity, code budget and session set shared by all listeners on this host. */
function pairedDevices(store: RemoteStore) {
  return {
    store,
    code: attempt(store.createCode),
    pair: (input: Parameters<RemoteStore["pair"]>[0], peer: string, signal?: AbortSignal) =>
      Effect.gen(function* () {
        const request = yield* attempt(() => store.pair(input, peer));
        if (store.settings().requireApproval) {
          const approved = yield* Effect.callback<boolean>((resume) => {
            const finish = (on: boolean) => {
              clearTimeout(timer);
              signal?.removeEventListener("abort", cancel);
              resume(Effect.succeed(on));
            };
            const cancel = () => finish(false);
            const timer = setTimeout(cancel, 120000);
            store.pending.set(request.device.id, {
              device: request.device,
              confirmation: request.confirmation,
              linkId: request.linkId,
              finish,
            });
            signal?.addEventListener("abort", cancel, { once: true });
            if (signal?.aborted) cancel();
            return Effect.sync(() => {
              clearTimeout(timer);
              signal?.removeEventListener("abort", cancel);
            });
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                store.pending.delete(request.device.id);
              }),
            ),
          );
          if (!approved || signal?.aborted)
            return yield* Effect.fail(
              new Refused(403, "Device approval was denied or expired. Ask for a new code."),
            );
        }
        return yield* attempt(request.admit);
      }),
    authenticate: (token: string | undefined) =>
      attempt(() => {
        const device = store.device(token);
        if (!device) throw new Refused(401, "This device is not paired, or its access was revoked.");
        return device;
      }),
    revoke: (id: string) => attempt(() => store.revoke(id)),
    save: (patch: Partial<Settings>) => attempt(() => store.save(patch)),
  };
}

export class PairedDevices extends Context.Service<PairedDevices, ReturnType<typeof pairedDevices>>()(
  "@w-code/remote/PairedDevices",
) {
  static layer(db: Database, now?: () => number) {
    return Layer.effect(
      PairedDevices,
      attempt(() => pairedDevices(remoteStore(db, now))),
    );
  }
  static fromStore(store: RemoteStore) {
    return Layer.succeed(PairedDevices, pairedDevices(store));
  }
}

/** Codes, device sessions and the settings of the gateway. */
export function remoteStore(db: Database, now: () => number = Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS remoteSettings(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS remoteDevices(
      id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, name TEXT NOT NULL, kind TEXT NOT NULL,
      created INTEGER NOT NULL, seen INTEGER NOT NULL);
  `);
  type Row = Settings & { id: string; privateKey: string; publicKey: string };
  const saved = db.query<{ data: string }, []>("SELECT data FROM remoteSettings").get();
  let row: Row;
  if (saved) row = JSON.parse(saved.data);
  else {
    const pair = generateKeyPairSync("x25519");
    const { x, d } = pair.privateKey.export({ format: "jwk" });
    row = { id: crypto.randomUUID(), publicKey: x!, privateKey: d!, network: "off", port: 0 };
    write();
  }
  function write() {
    db.run("INSERT OR REPLACE INTO remoteSettings VALUES(1,?)", [JSON.stringify(row)]);
  }
  if (
    !db
      .query<{ name: string }, []>("PRAGMA table_info(remoteDevices)")
      .all()
      .some((column) => column.name === "scopes")
  )
    db.exec("ALTER TABLE remoteDevices ADD COLUMN scopes TEXT");
  const codes = new Map<string, PairingLink>();
  const pending = new Map<
    string,
    { device: Device; confirmation: string; linkId: string; finish: (on: boolean) => void }
  >();
  const limit = tries(now);
  const byToken = db.query<DeviceRow, [string]>(
    "SELECT id,name,kind,created,seen,scopes FROM remoteDevices WHERE token=?",
  );
  const listed = db.query<DeviceRow, [number]>(
    "SELECT id,name,kind,created,seen,scopes FROM remoteDevices WHERE seen>? ORDER BY created DESC,rowid DESC",
  );
  const touch = db.query("UPDATE remoteDevices SET seen=? WHERE id=?");
  const drop = db.query("DELETE FROM remoteDevices WHERE id=?");
  const add = db.query("INSERT INTO remoteDevices VALUES(?,?,?,?,?,?,?)");
  const shown = ({ id, name, kind, created, seen, scopes }: DeviceRow): Device => ({
    ...(scopes !== null && { scopes: JSON.parse(scopes) }),
    id,
    name,
    kind: kind as Device["kind"],
    created,
    seen,
  });
  function expire() {
    for (const [hash, link] of codes) if (link.expires <= now()) codes.delete(hash);
    db.run("DELETE FROM remoteDevices WHERE seen<=?", [now() - IDLE_LIFETIME]);
  }
  return {
    pending,
    get id() {
      return row.id;
    },
    get publicKey() {
      return row.publicKey;
    },
    get privateKey() {
      return row.privateKey;
    },
    get label() {
      return row.label ?? cleanName(hostname(), "This computer");
    },
    settings: (): Settings => ({
      network: row.network,
      port: row.port,
      tailscaleServe: row.tailscaleServe,
      httpsPort: row.httpsPort,
      defaultEndpoint: row.defaultEndpoint,
      relay: row.relay,
      inbox: row.inbox,
      requireApproval: row.requireApproval,
      alerts: row.alerts,
      devServers: row.devServers,
      label: row.label,
      outside: row.outside,
    }),
    save(patch: Partial<Settings>) {
      row = { ...row, ...patch };
      write();
    },
    pairingLinks: () => [...codes.values()].filter((link) => link.expires > now()),
    revokeLink(id: string) {
      for (const [hash, link] of codes) if (link.id === id) codes.delete(hash);
    },
    createCode(label?: string, scopes?: ClientScope[]) {
      if (
        scopes !== undefined &&
        (!Array.isArray(scopes) ||
          !scopes.length ||
          !scopes.every((scope) => standardScopes.includes(scope)))
      )
        throw Error("Select at least one valid permission.");
      expire();
      // The oldest code gives way, so a forgotten dialog cannot block a new one.
      if (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value!);
      const code = newCode();
      const created = now();
      const link: PairingLink = {
        id: crypto.randomUUID(),
        created,
        expires: created + CODE_LIFETIME,
        label: cleanName(label, "") || undefined,
        scopes: scopes && [...new Set(scopes)],
      };
      codes.set(hashOf(code), link);
      return { code, ...link };
    },
    /** Swaps a code for a session. The code is spent whether or not the answer arrives. */
    pair(input: { code?: unknown; name?: unknown; kind?: unknown }, who: string) {
      limit.check(who);
      const code = readCode(input.code);
      const hash = code && hashOf(code);
      const link = hash === undefined ? undefined : codes.get(hash);
      if (hash) codes.delete(hash);
      if (!link || link.expires <= now()) {
        limit.fail(who);
        throw new Refused(401, "This code is wrong, expired or already used.");
      }
      expire();
      if (listed.all(0).length + pending.size >= MAX_DEVICES)
        throw new Refused(403, "Too many paired devices. Revoke one first.");
      const kind = input.kind === "app" || input.kind === "machine" ? input.kind : "browser";
      const device: Device = {
        id: crypto.randomUUID(),
        name: link.label ?? cleanName(input.name, "Unnamed device"),
        scopes: link.scopes,
        kind,
        created: now(),
        seen: now(),
      };
      return {
        device,
        linkId: link.id,
        confirmation: code!.slice(-4),
        admit() {
          const token = newSecret();
          add.run(
            device.id,
            hashOf(token),
            device.name,
            kind,
            device.created,
            device.seen,
            device.scopes ? JSON.stringify(device.scopes) : null,
          );
          return { token, device };
        },
      };
    },
    /** The device a session belongs to. Using it keeps it alive. */
    device(token: string | undefined): Device | undefined {
      if (!token || token.length > 128) return;
      const found = byToken.get(hashOf(token));
      if (!found) return;
      if (found.seen <= now() - IDLE_LIFETIME) {
        drop.run(found.id);
        return;
      }
      if (found.seen < now() - 60_000) touch.run((found.seen = now()), found.id);
      return shown(found);
    },
    devices: () => listed.all(now() - IDLE_LIFETIME).map(shown),
    revoke: (id: string) => drop.run(id).changes > 0,
  };
}
