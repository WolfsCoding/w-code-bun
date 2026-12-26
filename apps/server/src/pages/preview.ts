import { previewAddress } from "@w-code/contracts/preview";
import { Context, Effect, Layer, Schedule } from "effect";
import { PageError, read } from "./files";

export class PreviewProbe extends Context.Service<
  PreviewProbe,
  {
    reach: (host: string, port: number) => Effect.Effect<void, PageError>;
  }
>()("w-code/PreviewProbe") {}

const local = PreviewProbe.of({
  // A losing connection can still succeed after cancellation. End it in the same promise.
  reach: (hostname, port) =>
    read(() =>
      Bun.connect({ hostname, port, socket: { data() {} } }).then((socket) => void socket.end()),
    ),
});
export const PreviewProbeLive = Layer.succeed(PreviewProbe, local);

/** Waits until a server on this computer listens at `address`. Other computers are not contacted. */
export const waitForPreview = Effect.fn("PreviewProbe.wait")(function* (
  address: unknown,
  signal: AbortSignal,
  timeout = 120_000,
) {
  const preview = typeof address === "string" ? previewAddress(address) : undefined;
  if (!preview) return yield* new PageError({ message: "Invalid preview address" });
  if (!preview.local) return true;
  if (signal.aborted || timeout <= 0) return false;
  const probe = yield* PreviewProbe;
  const { hostname, port, protocol } = preview.url;
  // A server listens on either address of a name such as localhost, and rarely on both.
  const hosts = /^[\d[]/.test(hostname) ? [hostname.replace(/[[\]]/g, "")] : ["127.0.0.1", "::1"];
  const number = Number(port) || (protocol === "https:" ? 443 : 80);
  const stopped = Effect.callback<boolean>((resume) => {
    const stop = () => resume(Effect.succeed(false));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop);
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });
  return yield* Effect.raceAll(hosts.map((host) => probe.reach(host, number))).pipe(
    Effect.retry(Schedule.spaced(300)),
    Effect.as(true),
    Effect.raceFirst(stopped),
    Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.succeed(false) }),
  );
});

export function previewReady(address: unknown, signal: AbortSignal, timeout?: number) {
  return Effect.runPromise(
    waitForPreview(address, signal, timeout).pipe(Effect.provideService(PreviewProbe, local)),
  );
}
