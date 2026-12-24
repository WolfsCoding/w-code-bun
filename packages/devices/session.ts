import type { TouchPhase } from ".";
import type { Viewer } from "./run";

type Point = { x: number; y: number };
/** A finger that goes down, moves in a straight line and goes up after `ms`. */
export async function drag(
  touch: (phase: TouchPhase, x: number, y: number) => unknown,
  from: Point,
  to: Point,
  ms: number,
) {
  await touch("down", from.x, from.y);
  const steps = Math.max(1, Math.round(ms / 16));
  for (let step = 1; step <= steps; step++) {
    await Bun.sleep(ms / steps);
    const at = (a: number, b: number) => a + ((b - a) * step) / steps;
    await touch("move", at(from.x, to.x), at(from.y, to.y));
  }
  await touch("up", to.x, to.y);
}

/** A connection to a running device that films it and takes input. */
type Session = {
  ended: Promise<void>;
  close: () => void;
  /** Sends the video until the returned function is called. */
  watch: (viewer: Viewer) => () => void;
};
/** One session for everyone who uses a device at the same time. It ends with the last of them. */
export function shareSession<T extends Session>(open: () => Promise<T>) {
  type Shared = { session: Promise<T>; users: number };
  let shared: Shared | undefined;
  function drop(one: Shared) {
    if (shared === one) shared = undefined;
  }
  async function use() {
    const mine = (shared ??= { session: open(), users: 0 });
    mine.users++;
    let released = false;
    function release() {
      if (released) return;
      released = true;
      if (--mine.users) return;
      drop(mine);
      void mine.session.then(
        (session) => session.close(),
        () => {},
      );
    }
    try {
      const session = await mine.session;
      void session.ended.then(() => drop(mine));
      return { session, release };
    } catch (error) {
      drop(mine);
      release();
      throw error;
    }
  }
  return {
    async watch(viewer: Viewer) {
      const { session, release } = await use();
      try {
        const leave = session.watch(viewer);
        return () => {
          leave();
          release();
        };
      } catch (error) {
        release();
        throw error;
      }
    },
    /** Does something in the session, which opens for it if none is. */
    async during<R>(work: (session: T) => R | Promise<R>) {
      const { session, release } = await use();
      try {
        return await work(session);
      } finally {
        release();
      }
    },
    /** The session that is open or opens, if one is. */
    current: async () => shared?.session.catch(() => undefined),
    close: () => void shared?.session.then((session) => session.close()).catch(() => {}),
  };
}
