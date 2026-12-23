const limit = 20_000;

/**
 * Reads the heights a page reports. A page that sizes itself from its frame can grow with it
 * forever, or swing between two heights and shake the conversation. Either is held still.
 */
export function heightFollower() {
  let last = 0;
  let step = 0;
  /** Where the current run of equal steps began. */
  let start = 0;
  let run = 0;
  let turns: number[] = [];
  let held: number | undefined;
  return (reported: number, now: number) => {
    if (held !== undefined) return held;
    const height = Math.min(limit, Math.max(0, Math.ceil(reported)));
    const by = height - last;
    if (!by) return height;
    if (last && by === step) {
      if (++run >= 8) held = start;
    } else {
      run = 0;
      start = last;
    }
    if (last && Math.sign(by) === -Math.sign(step)) {
      turns = [...turns.filter((at) => now - at < 1000), now];
      if (turns.length >= 4) held = Math.max(height, last);
    }
    step = last ? by : 0;
    last = height;
    return held ?? height;
  };
}
