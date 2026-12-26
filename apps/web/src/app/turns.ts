import type { Job, OutputFrame, WireEvent } from "@w-code/contracts";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { Disconnected, untilLost, whenConnected } from "./connection";
import { HostError, invalidResponse, lost, post } from "./transport";

type Turn = { workspace: string; id: string; turnId: string };
type Terminal = Extract<WireEvent, { type: "end" | "error" }>;

/** The scope owns only this reader. Cancelling it detaches the subscriber from the host journal. */
function readLines<A, End = never>(response: Response, receive: (event: A) => End | undefined) {
  return Effect.acquireUseRelease(
    Effect.try({ try: () => response.body!.getReader(), catch: invalidResponse }),
    (reader) =>
      Effect.gen(function* () {
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = yield* Effect.tryPromise({ try: () => reader.read(), catch: lost });
          if (done) return;
          const lines = (buffer + decoder.decode(value, { stream: true })).split("\n");
          buffer = lines.pop()!;
          for (const line of lines) {
            const event = yield* Effect.try({
              try: () => JSON.parse(line) as A,
              catch: invalidResponse,
            });
            const end = receive(event);
            if (end !== undefined) return end;
          }
        }
      }),
    (reader) =>
      Effect.tryPromise(() => reader.cancel()).pipe(
        Effect.ignore,
        Effect.ensuring(Effect.sync(() => reader.releaseLock())),
      ),
  );
}

export function followTurnEffect(turn: Turn, show: (event: WireEvent) => void) {
  return post("follow", turn).pipe(
    Effect.flatMap((response) =>
      readLines<WireEvent>(response, (event) => {
        show(event);
      }),
    ),
  );
}
export function followOutputEffect(
  command: Turn & { step: string },
  show: (frame: OutputFrame) => void,
) {
  return post("commandOutput", command).pipe(
    Effect.flatMap((response) =>
      readLines<OutputFrame>(response, (frame) => {
        show(frame);
      }),
    ),
  );
}

/** A reloaded page only follows. After an ambiguous send, consult the journal before resubmitting. */
export const runTurn = Effect.fn("HostTransport.runTurn")(function* (
  job: Job,
  emit: (event: WireEvent) => void,
  reconnect: boolean,
  again: () => void,
) {
  const turn = { workspace: job.workspace, id: job.id, turnId: job.turnId };
  let accepted = reconnect;
  let probe = false;
  let replay = false;
  while (true) {
    yield* whenConnected;
    const follow = accepted || probe;
    const attempt = Effect.acquireUseRelease(
      Effect.sync(untilLost),
      ({ signal }) =>
        Effect.gen(function* () {
          const response = yield* follow ? post("follow", turn, signal) : post("run", job, signal);
          accepted = !!job.turnId || reconnect;
          const terminal = yield* readLines<WireEvent, Terminal>(response, (event) => {
            if (event.type === "end" || event.type === "error") return event;
            if (replay) {
              replay = false;
              again();
            }
            emit(event);
          });
          if (!terminal) return yield* Effect.fail(new HostError("Agent connection closed"));
          return terminal;
        }),
      (connection) => Effect.sync(connection.stop),
    );
    const result = yield* Effect.result(attempt);
    if (Result.isSuccess(result)) return result.success;
    if (result.failure instanceof Disconnected) {
      probe = !!job.turnId && !accepted;
      replay = true;
    } else if (probe && !accepted && result.failure.message === "Unknown turn") {
      probe = false;
    } else return yield* Effect.fail(result.failure);
  }
});
