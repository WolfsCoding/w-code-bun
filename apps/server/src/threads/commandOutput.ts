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

// Trim on delivery and at most once per extra window of output. Slicing a full
// window on every appended line otherwise copies 64 KiB for a few new bytes.
function trim(live: Live) {
  const from = live.text.length - KEPT;
  if (from <= 0) return;
  const start = live.text.indexOf("\n", from) + 1 || from;
  live.text = live.text.slice(start);
  live.cut += start;
}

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
  const running = new Map<string, Map<string, Live>>();
  function entry(thread: string, step: string) {
    let commands = running.get(thread);
    if (!commands) running.set(thread, (commands = new Map()));
    let live = commands.get(step);
    if (!live)
      commands.set(step, (live = { text: "", cut: 0, version: 0, ended: false, wake: new Set() }));
    return live;
  }
  function finish(live: Live) {
    trim(live);
    live.ended = true;
    for (const wake of live.wake) wake();
  }
  return {
    write(thread: string, { step, value, whole }: Extract<AgentEvent, { type: "output" }>) {
      const live = entry(thread, step);
      const continues = !whole || (!live.cut && value.startsWith(live.text));
      if (!continues) {
        live.cut = 0;
        live.version++;
      }
      live.text = whole ? value : live.text + value;
      if (live.text.length > 2 * KEPT) trim(live);
      for (const wake of live.wake) wake();
    },
    printed: (thread: string, step: string) => !!running.get(thread)?.get(step)?.text,
    /** Ends the output of a command and the streams that follow it. Returns what it printed. */
    end(thread: string, step: string) {
      const commands = running.get(thread);
      const live = commands?.get(step);
      if (!commands || !live) return;
      commands.delete(step);
      if (!commands.size) running.delete(thread);
      finish(live);
      return all(live);
    },
    /** Ends what is left of a thread's turn. */
    close(thread: string) {
      const commands = running.get(thread);
      running.delete(thread);
      commands?.forEach(finish);
    },
    follow(thread: string, step: string) {
      const live = entry(thread, step);
      let version = -1;
      let sent = 0;
      let nextFrame = 0;
      let gone = false;
      let wake: (() => void) | undefined;
      function next(): OutputFrame | undefined {
        trim(live);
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
            // Deliver the first line after a quiet period immediately. Only
            // throttle consecutive frames of a burst.
            const wait = nextFrame - performance.now();
            if (wait > 0 && !live.ended && !gone) await Bun.sleep(Math.ceil(wait));
            frame = next();
          }
          if (gone) return;
          if (frame) {
            if (frame.value) nextFrame = performance.now() + FRAME;
            controller.enqueue(line(frame));
          } else controller.close();
        },
        cancel() {
          gone = true;
          wake?.();
        },
      });
    },
  };
}
