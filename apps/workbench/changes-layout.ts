// W Code groups window resize events within 200ms. A held sash stays in the
// same gesture even when the pointer pauses longer than that.
export function observeDiffWidth(
  pane: HTMLElement,
  measure: (width: number, smoothStart?: number) => void,
) {
  const view = pane.ownerDocument.defaultView!;
  let last: number | undefined;
  let start: number | undefined;
  let pointerDown = false;
  let windowEvents = 0;
  let idle: number | undefined;

  function finish() {
    view.clearTimeout(idle);
    start = undefined;
    windowEvents = 0;
    pointerDown = false;
  }
  function schedule() {
    view.clearTimeout(idle);
    if (!pointerDown) idle = view.setTimeout(finish, 200);
  }
  function down() {
    pointerDown = true;
    view.clearTimeout(idle);
  }
  function resize() {
    // The W Code workbench lays out the editor before the diff widget
    // counts this window event. A two-step 900 -> 901 -> 1200 stays split.
    update();
    windowEvents++;
    schedule();
  }
  function update() {
    const width = pane.clientWidth;
    if (!width || last === width) return;
    if (last !== undefined) {
      start ??= last;
      schedule();
    }
    last = width;
    measure(width, pointerDown || windowEvents > 1 ? start : undefined);
  }

  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  view.addEventListener("pointerdown", down, options);
  view.addEventListener("pointerup", finish, options);
  view.addEventListener("pointercancel", finish, options);
  view.addEventListener("blur", finish, { signal: events.signal });
  view.addEventListener("resize", resize, { signal: events.signal });
  const observer = new ResizeObserver(update);
  observer.observe(pane);
  update();
  return () => {
    events.abort();
    observer.disconnect();
    finish();
  };
}

export type AutomaticLayout = "narrow" | "wide" | "temporary";
export function automaticLayout(
  previous: AutomaticLayout | undefined,
  width: number,
  smoothStart?: number,
): AutomaticLayout {
  if (width <= 900) return "narrow";
  // The temporary inline view outlives the gesture. A fresh comparison,
  // choosing Auto again or returning to a narrow width clears it.
  if (previous === "temporary" || (smoothStart !== undefined && smoothStart <= 900)) return "temporary";
  return "wide";
}
