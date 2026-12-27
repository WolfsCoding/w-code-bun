import type { Info, Project, State } from "@w-code/contracts";
import { applyChanges, type SyncChanges } from "@w-code/contracts/sync";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import { rebase } from "./rebase";
import { stateSaves } from "./saves";
import { callEffect, HostError, lost } from "./transport";

// A stalled read must release queued work just as a stalled persist does.
const readDeadline = Effect.timeoutOrElse({ duration: 120_000, orElse: () => Effect.fail(lost()) });

function saved(state: State, unsaved?: string[]) {
  if (!unsaved?.length) return state;
  const pending = new Set(unsaved);
  return { ...state, threads: state.threads.filter(({ id }) => !pending.has(id)) };
}

export type Apply = (
  update: (state: State) => State,
  changes: Pick<SyncChanges, "projects" | "activeTurns" | "removed">,
) => void;

/** Reads and writes both advance the same page on the host. Never let them overlap. */
export function stateWriter(initial: Pick<Info, "state" | "unsaved" | "remote">, apply: Apply) {
  let base = saved(initial.state, initial.unsaved);
  const saves = stateSaves(base.threads);
  const line = Semaphore.makeUnsafe(1);
  let reload: boolean | HostError = false;
  const load = Effect.gen(function* () {
    // Transport is navigating away. Don't rejoin a refused page from a queued save.
    if (reload instanceof HostError) return yield* Effect.fail(reload);
    const info = yield* callEffect("init").pipe(readDeadline);
    if (!Array.isArray(info?.state?.threads) || !Array.isArray(info.projects))
      return yield* Effect.fail(new HostError("Invalid workspace snapshot"));
    const { state, update, removed } = rebase(base, info.state);
    apply(update, {
      projects: info.projects,
      activeTurns: info.activeTurns ?? [],
      removed,
    });
    // The host already has this snapshot. Only the edits replayed above need writing.
    base = saved(state, info.unsaved);
    saves.take(
      base,
      info.projects.filter((project) => !project.archived),
      info.scratch,
    );
    reload = false;
  });
  const refresh = line.withPermit(
    Effect.gen(function* () {
      if (reload) return yield* load;
      // Even an interrupted or undecodable answer may already count as delivered.
      reload = true;
      const result = yield* Effect.result(callEffect("sync").pipe(readDeadline));
      if (Result.isFailure(result)) {
        const error = result.failure;
        if (error instanceof HostError && (error.status === 401 || error.status === 409)) reload = error;
        return yield* load;
      }
      const changes = result.success;
      if (
        ![changes?.added, changes?.removed, changes?.patches, changes?.activeTurns].every(Array.isArray)
      )
        return yield* load;
      apply((state) => applyChanges(state, changes), changes);
      base = applyChanges(base, changes);
      reload = false;
    }),
  );
  function save(read: () => State, projects: Project[], scratch?: string) {
    if (initial.remote?.scopes && !initial.remote.scopes.includes("operate")) return Effect.void;
    return line.withPermit(
      Effect.gen(function* () {
        if (reload) yield* load;
        // A queued save must see any changes applied while waiting for the permit.
        const next = read();
        const changed = saves.take(next, projects, scratch);
        // The host limits each project's request separately. Save destinations before removing sources.
        yield* Effect.forEach(
          changed,
          ({ project, threads, removed }) =>
            callEffect("persist", { ...next, threads }, project ? [project] : [], true, removed),
          { discard: true, concurrency: 1 },
        ).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (exit._tag === "Failure") saves.failed(changed);
            }),
          ),
        );
        base = next;
      }),
    );
  }
  return { refresh, save, forget: saves.forget };
}
