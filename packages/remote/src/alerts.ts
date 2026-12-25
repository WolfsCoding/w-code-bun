import type { Database } from "bun:sqlite";
import type { AlertMode, Device } from "./types";

export type AlertEvent = "finished" | "failed" | "asks";
export type Push = {
  to: string;
  title: string;
  body: string;
  /** Random ids. The app opens the thread with them, and nobody else can. */
  data: { host: string; thread: string };
};
/** Hands alerts to a push service. Says for each whether that app is gone for good. */
export type PushSender = (pushes: Push[]) => Promise<{ gone: boolean }[]>;
/** Only an app on a phone sends these, about itself. */
export type PhoneAlertAction = { type: "on"; token: string } | { type: "off" };

const SERVICE = "https://exp.host/--/api/v2/push/send";
const PATIENCE = 10_000;
const isPushToken = (token: unknown): token is string =>
  typeof token === "string" && /^Expo(nent)?PushToken\[[\w-]{8,128}\]$/.test(token);

/** Expo's push service, which passes alerts on to Apple and Google. */
export function expoPush(
  ask: (url: string, init: RequestInit) => Promise<Response> = fetch,
): PushSender {
  return async (pushes) => {
    const response = await ask(SERVICE, {
      method: "POST",
      headers: { "Content-Type": "application/json", accept: "application/json" },
      signal: AbortSignal.timeout(PATIENCE),
      body: JSON.stringify(
        pushes.map((push) => ({
          ...push,
          sound: "default",
          priority: "high",
          channelId: "agents",
          ttl: 86400,
        })),
      ),
    });
    if (!response.ok) throw Error("The push service answered " + response.status);
    const { data } = (await response.json()) as { data?: { details?: { error?: string } }[] };
    return pushes.map((_, i) => ({ gone: data?.[i]?.details?.error === "DeviceNotRegistered" }));
  };
}

const plain: Record<AlertEvent, string> = {
  finished: "An agent finished.",
  failed: "An agent stopped with an error.",
  asks: "An agent needs your answer.",
};
const named: Record<AlertEvent, string> = {
  finished: "Finished",
  failed: "Stopped with an error",
  asks: "Needs your answer",
};
/** What a lock screen shows. The title and the project go along only when the user chose that. */
export function alertText(
  mode: Exclude<AlertMode, "off">,
  event: AlertEvent,
  { title, project }: { title?: string; project?: string },
) {
  if (mode === "private") return { title: "W Code", body: plain[event] };
  return {
    title: (title || "W Code").slice(0, 100),
    body: named[event] + (project ? " in " + project.slice(0, 100) : ""),
  };
}

/** Alerts for paired phones. Each phone asks for its own, and loses them with its session. */
export function phoneAlerts(
  db: Database,
  deps: {
    host: string;
    mode: () => AlertMode;
    /** Those whose access has not ended. */
    devices: () => Device[];
    send: PushSender;
  },
) {
  // The trigger covers every way a session ends: revoked, signed out or unused.
  db.exec(`
    CREATE TABLE IF NOT EXISTS remoteAlerts(device TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE);
    CREATE TRIGGER IF NOT EXISTS remoteAlertsEnd AFTER DELETE ON remoteDevices
      BEGIN DELETE FROM remoteAlerts WHERE device=OLD.id; END;
  `);
  const save = db.query("INSERT OR REPLACE INTO remoteAlerts VALUES(?,?)");
  const drop = db.query("DELETE FROM remoteAlerts WHERE device=?");
  const forget = db.query("DELETE FROM remoteAlerts WHERE token=?");
  const tokenOf = db.query<{ token: string }, [string]>("SELECT token FROM remoteAlerts WHERE device=?");
  return {
    /** Answers with whether this computer sends alerts at all. */
    act(device: Device, action: PhoneAlertAction) {
      if (action?.type === "on") {
        if (!isPushToken(action.token)) throw Error("This phone sent no valid push address.");
        save.run(device.id, action.token);
      } else if (action?.type === "off") drop.run(device.id);
      else throw Error("Unknown request");
      return { mode: deps.mode() };
    },
    async notify(event: AlertEvent, thread: string, about: { title?: string; project?: string }) {
      const mode = deps.mode();
      if (mode === "off") return;
      const text = alertText(mode, event, about);
      const pushes = deps.devices().flatMap((device) => {
        const to = tokenOf.get(device.id)?.token;
        return to ? [{ to, ...text, data: { host: deps.host, thread } }] : [];
      });
      if (!pushes.length) return;
      try {
        const results = await deps.send(pushes);
        for (const [i, { gone }] of results.entries()) if (gone) forget.run(pushes[i].to);
      } catch {
        // The thread shows what happened. The error could name the phone's push address.
        console.error("An alert could not be sent to a phone.");
      }
    },
  };
}
