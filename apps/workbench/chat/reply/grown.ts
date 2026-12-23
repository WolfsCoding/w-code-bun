const event = "chat-grown";

/** Tells the conversation that part of a reply got taller after it was rendered. */
export const grown = (part: Element) => part.dispatchEvent(new Event(event, { bubbles: true }));

/** Calls `listener` once for all parts that grew together, before they are painted. */
export function onGrown(log: Element, listener: () => void) {
  let waiting = false;
  const heard = () => {
    if (waiting) return;
    waiting = true;
    queueMicrotask(() => {
      waiting = false;
      listener();
    });
  };
  log.addEventListener(event, heard);
  return () => log.removeEventListener(event, heard);
}
