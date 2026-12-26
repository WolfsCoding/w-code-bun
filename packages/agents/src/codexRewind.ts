import { Effect } from "effect";
import type { Json } from "./appServer";

type Call = (method: string, params: Json) => Promise<Json>;
type Request = (method: string, params: Json) => Effect.Effect<Json, Error>;
type Page = { data: { id: string }[]; nextCursor?: string | null };

/** Sessions from before Codex saved them in pages can only be shortened in a copy. */
export const rewindsInPlaceEffect = Effect.fn("Codex.rewindsInPlace")(function* (
  call: Request,
  threadId: string,
) {
  const { thread } = yield* call("thread/read", { threadId, includeTurns: false });
  return (thread as { historyMode?: string }).historyMode === "paginated";
});

/**
 * Takes every turn after `kept` out of a loaded session. When `kept` is the newest one it does
 * nothing, so it can be repeated. Adapted from T3 Code's CodexThreadRevert.ts.
 */
export const rewindToEffect = Effect.fn("Codex.rewindTo")(function* (
  call: Request,
  threadId: string,
  kept: string,
) {
  let oldest: string | undefined;
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const { data, nextCursor }: Page = (yield* call("thread/turns/list", {
      threadId,
      cursor,
      limit: 100,
      sortDirection: "desc",
      itemsView: "notLoaded",
    })) as Page;
    for (const { id } of data) {
      if (id !== kept) oldest = id;
      else return oldest ? yield* call("thread/revert", { threadId, beforeTurnId: oldest }) : undefined;
    }
    cursor = nextCursor && !seen.has(nextCursor) ? nextCursor : null;
    if (cursor) seen.add(cursor);
  } while (cursor);
  return yield* Effect.fail(
    Error(
      "Codex no longer has the turn this thread was rewound to. Choose Start fresh provider session in the thread's actions to go on.",
    ),
  );
});

const fromCall =
  (call: Call): Request =>
  (method, params) =>
    Effect.tryPromise({
      try: () => call(method, params),
      catch: (cause) => (cause instanceof Error ? cause : Error(String(cause))),
    });
export const rewindsInPlace = (call: Call, threadId: string) =>
  Effect.runPromise(rewindsInPlaceEffect(fromCall(call), threadId));
export const rewindTo = (call: Call, threadId: string, kept: string) =>
  Effect.runPromise(rewindToEffect(fromCall(call), threadId, kept));
