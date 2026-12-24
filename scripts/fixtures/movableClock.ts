import type { TaskClock } from "../../packages/host/tasks/tasks";

/** A clock for scheduled tasks. Nothing moves its time but `advance`, which runs what is due. */
export function movableClock(time: number, zone: string) {
  const timers = new Set<{ at: number; run: () => void }>();
  function flush() {
    for (const timer of [...timers]) if (timer.at <= world.time && timers.delete(timer)) timer.run();
  }
  const clock: TaskClock = {
    now: () => world.time,
    zone: () => zone,
    after(ms, run) {
      const timer = { at: world.time + ms, run };
      timers.add(timer);
      if (ms <= 0) setImmediate(flush);
      return () => timers.delete(timer);
    },
  };
  const world = {
    time,
    clock,
    timers,
    advance(to: number) {
      world.time = to;
      flush();
    },
  };
  return world;
}
