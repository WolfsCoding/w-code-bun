import { Context, Effect, Layer } from "effect";

export type TaskClock = {
  now: () => number;
  /** The time zone daily and weekly runs are counted in. */
  zone: () => string;
  /** Calls run once after ms. Returns what cancels it. */
  after: (ms: number, run: () => void) => () => void;
};

export const systemClock: TaskClock = {
  now: Date.now,
  zone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

export class ScheduleClock extends Context.Service<ScheduleClock, TaskClock>()("w-code/tasks/Clock") {}
export const clockLayer = (clock = systemClock) => Layer.succeed(ScheduleClock, clock);

/** One interruptible alarm. Calculate deadlines with the same clock that wakes the scheduler. */
export const alarm = Effect.fn("tasks.alarm")(function* (deadline: number, heartbeat: number) {
  const clock = yield* ScheduleClock;
  const delay = Math.min(Math.max(deadline - clock.now(), 0), heartbeat);
  yield* Effect.callback<void>((resume) => {
    const cancel = clock.after(delay, () => resume(Effect.void));
    return Effect.sync(cancel);
  });
});
