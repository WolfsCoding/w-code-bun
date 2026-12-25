import type { AgentEvent } from "@w-code/agents";
import type { OutputFrame } from "@w-code/contracts";

/** How much of an output is kept, from its end. */
const KEPT = 64 * 1024;
/** How often a page hears of new output. */
const FRAME = 100;

type Live = {
  text: string;
  /** How much was printed before `text`. */
  cut: number;
  /** Counts how often the output was replaced instead of continued. */
  version: number;
  ended: boolean;
  wake: Set<() => void>;
};

const all = ({ text, cut }: Live): OutputFrame => ({
  value: text,
  whole: true,
  ...(cut ? { cut: true } : {}),
});
const line = (frame: OutputFrame) => new TextEncoder().encode(JSON.stringify(frame) + "\n");

/** The stream of a command that ended. */
export const endedOutput = (output: OutputFrame = { value: "", whole: true }) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(line(output));
      controller.close();
    },
  });

/**
 * The output of commands while they run. It goes only to the pages that show it, and never into
 * the journal, where every line of a long build would stay.
 */
export function commandOutputs() {
  const running = new Map<string, Live>();
  const key = (thread: string, step: string) => JSON.stringify([thread, step]);
  function entry(id: string) {
    let live = running.get(id);
    if (!live) running.set(id, (live = { text: "", cut: 0, version: 0, ended: false, wake: new Set() }));
    return live;
  }
  function finish(id: string, live: Live) {
    live.ended = true;
    running.delete(id);
    for (const wake of live.wake) wake();
  }
  return {
    write(thread: string, { step, value, whole }: Extract<AgentEvent, { type: "output" }>) {
      const live = entry(key(thread, step));
      const continues = !whole || (!live.cut && value.startsWith(live.text));
      if (!continues) {
        live.cut = 0;
        live.version++;
      }
      const text = whole ? value : live.text + value;
      const from = text.length - KEPT;
      const start = from > 0 ? text.indexOf("\n", from) + 1 || from : 0;
      live.text = text.slice(start);
      live.cut += start;
      for (const wake of live.wake) wake();
    },
    printed: (thread: string, step: string) => !!running.get(key(thread, step))?.text,
    /** Ends the output of a command and the streams that follow it. Returns what it printed. */
    end(thread: string, step: string) {
      const id = key(thread, step);
      const live = running.get(id);
      if (!live) return;
      finish(id, live);
      return all(live);
    },
    /** Ends what is left of a thread's turn. */
    close(thread: string) {
      for (const [id, live] of running) if (JSON.parse(id)[0] === thread) finish(id, live);
    },
    follow(thread: string, step: string) {
      const live = entry(key(thread, step));
      let version = -1;
      let sent = 0;
      let gone = false;
      let wake: (() => void) | undefined;
      function next(): OutputFrame | undefined {
        const before = sent;
        const whole = version !== live.version || before < live.cut;
        version = live.version;
        sent = live.cut + live.text.length;
        if (whole) return all(live);
        if (before < sent) return { value: live.text.slice(before - live.cut) };
      }
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          let frame = next();
          while (!frame && !live.ended && !gone) {
            await new Promise<void>((resolve) => live.wake.add((wake = resolve)));
            live.wake.delete(wake!);
            // Lets a burst of lines arrive together.
            if (!live.ended && !gone) await Bun.sleep(FRAME);
            frame = next();
          }
          if (gone) return;
          if (frame) controller.enqueue(line(frame));
          else controller.close();
        },
        cancel() {
          gone = true;
          wake?.();
        },
      });
    },
  };
}
