// Follows the minimap of T3 Code's MessagesTimeline.logic.ts.
import type { Message } from "../../../packages/protocol";
import { CONTINUE_PROMPT } from "../../../packages/protocol/transcript";

/** A message the user sent, with the last answer it got. */
export type Turn = { index: number; text: string; reply: string };

export function turnsOf(messages: Message[]) {
  const turns: Turn[] = [];
  messages.forEach(({ role, text }, index) => {
    if (role === "user" && text !== CONTINUE_PROMPT) turns.push({ index, text, reply: "" });
    else if (role === "assistant" && text.trim() && turns.length) turns.at(-1)!.reply = text;
  });
  return turns;
}

/** How far below the top a message stops that the minimap goes to. */
export const inset = 24;

export type Seen = { current: number; first: number; last: number };
/**
 * The turns on screen, and the current one, which previous and next count from: the first whose
 * message can be seen, or else the one being read. `boxes` are the messages of the last turns.
 */
export function seen(
  count: number,
  boxes: { top: number; bottom: number }[],
  view: { top: number; bottom: number },
): Seen {
  const hidden = count - boxes.length;
  // A pixel more than the inset, as scroll positions are rounded.
  const line = view.top + inset + 1;
  const after = boxes.findIndex((box) => box.bottom > line);
  const reading = hidden + (after < 0 ? boxes.length : after);
  const visible = after >= 0 && boxes[after].top < view.bottom;
  return {
    current: Math.max(0, visible ? reading : reading - 1),
    first: Math.max(0, hidden + boxes.filter((box) => box.top <= view.top).length - 1),
    last: Math.max(0, hidden + boxes.filter((box) => box.top < view.bottom).length - 1),
  };
}

/** How many marks fit on a rail. With more turns than that, neighbors share a mark. */
export const markCount = (turns: number, height: number) =>
  height > 0 ? Math.min(turns, Math.max(2, Math.floor(height / 5) + 1)) : turns;
export const markOf = (turn: number, turns: number, marks: number) =>
  marks >= turns ? turn : Math.round((turn / (turns - 1)) * (marks - 1));
/** The turn at a part of the rail, from 0 at its top to 1. */
export const turnAt = (part: number, turns: number) =>
  Math.round(Math.max(0, Math.min(1, part)) * (turns - 1));
