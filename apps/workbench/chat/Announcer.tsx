import { useEffect, useRef, useState } from "react";
import type { Message } from "../../../packages/protocol";
import { usePreferences } from "../settings/context";
import { announce } from "./display";

/** Speaks the open thread. The transcript itself is silent, or streaming would never stop talking. */
export function Announcer({ busy, messages }: { busy: string; messages: Message[] }) {
  const { announcements } = usePreferences();
  const before = useRef({ busy, messages });
  const count = useRef(0);
  const [lines, say] = useState<{ id: number; text: string }[]>([]);
  useEffect(() => {
    const now = { busy, messages };
    const next = announce(before.current, now, announcements);
    before.current = now;
    if (next.length)
      say((old) => [...old, ...next.map((text) => ({ id: count.current++, text }))].slice(-12));
  }, [busy, messages]);
  return (
    <div className="chat-announcer" role="status" aria-live="polite" aria-atomic="false">
      {lines.map(({ id, text }) => (
        <p key={id}>{text}</p>
      ))}
    </div>
  );
}
