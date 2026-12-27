import { modelPattern, type Preferences } from "@w-code/preferences";
import type { LogEvent } from "@w-code/diagnostics";

type Tier = Preferences["telemetryTier"];
type Turn = Omit<Extract<LogEvent, { event: "turn" }>, "event" | "time">;

export function collector(env: Record<string, string | undefined> = process.env) {
  const address = env.WCB_TELEMETRY_URL;
  const url = address && URL.canParse(address) ? new URL(address) : undefined;
  return url?.protocol === "https:" && !url.username && !url.password ? url : undefined;
}

/** W Code has no vendor collector. Without an explicit destination only session counts are kept. */
export function telemetry(
  read: () => Tier,
  env: Record<string, string | undefined> = process.env,
  send: (url: URL, init: RequestInit) => Promise<Response> = fetch,
) {
  const locked = /^(1|true|yes|on)$/i.test(env.DO_NOT_TRACK?.trim() ?? "");
  const destination = collector(env);
  const tier = () => (locked ? "off" : read());
  const pending = new Set<AbortController>();
  const providers = new Map<string, number>();
  let errors = 0;
  let seconds = 0;
  let failed = 0;
  function reset() {
    for (const controller of pending) controller.abort();
    pending.clear();
    providers.clear();
    errors = seconds = failed = 0;
  }
  async function post(data: object) {
    if (!destination || pending.size >= 4) return;
    const controller = new AbortController();
    pending.add(controller);
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await send(destination, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(data),
        redirect: "error",
        signal: controller.signal,
      });
      await response.body?.cancel();
      if (!response.ok && pending.has(controller)) failed++;
    } catch {
      if (pending.has(controller)) failed++;
    } finally {
      clearTimeout(timer);
      pending.delete(controller);
    }
  }
  return {
    reset,
    config: { locked, destination: destination?.origin },
    summary: () => ({ providers: Object.fromEntries(providers), errors, seconds, failed }),
    turn({ provider, outcome, seconds: duration, problem }: Turn, model?: string) {
      const level = tier();
      if (level !== "minimal" && level !== "full") return;
      providers.set(provider, (providers.get(provider) ?? 0) + 1);
      const basic = { event: "turn", provider };
      if (level === "minimal") return void post(basic);
      seconds += Math.round(duration);
      if (outcome === "failed") errors++;
      void post({
        ...basic,
        outcome,
        seconds: Math.round(duration),
        error: problem?.name,
        model: model && modelPattern.test(model) ? model : undefined,
      });
    },
    error(source: "page" | "request", name: string) {
      if (tier() !== "full") return;
      errors++;
      void post({ event: "error", source, name });
    },
  };
}
