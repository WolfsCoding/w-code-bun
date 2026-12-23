const event = "chat-grown";

/** Tells the conversation that part of a reply got taller after it was rendered. */
export const grown = (part: Element) => part.dispatchEvent(new Event(event, { bubbles: true }));

export function onGrown(log: Element, listener: () => void) {
  log.addEventListener(event, listener);
  return () => log.removeEventListener(event, listener);
}
