import { useEffect, useRef, useState, type ReactNode } from "react";
import { CornerUpLeft, MessageCircleQuestionMark, Trash2, X } from "lucide-react";
import type { Thread } from "../../../packages/protocol";
import { ActionMenu, type MenuItem } from "../ui/popover";
import { age } from "../app/state";
import { sideResult } from "./sideChats";
import "./threads.css";

/** The button in a thread's header: its side chats, or a new one when it has none. */
export function SideChatsButton({
  chats,
  shown,
  status,
  open,
}: {
  chats: Thread[];
  shown?: string;
  status: Record<string, string>;
  /** Without an id it opens a new one. */
  open: (id?: string) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement>();
  const waiting = chats.some((chat) => chat.id !== shown && (chat.unread || status[chat.id]));
  const items: MenuItem[] = [
    { label: "New Side Chat", action: () => open() },
    ...chats.map((chat, index) => ({
      label: chat.title,
      hint: status[chat.id] || age(chat.updated),
      checked: chat.id === shown,
      separatorBefore: !index,
      action: () => open(chat.id),
    })),
  ];
  return (
    <>
      <button
        data-tip
        aria-label={chats.length ? "Side chats" : "Ask in a side chat"}
        className="th-side-button"
        data-waiting={waiting || undefined}
        aria-haspopup={chats.length ? "menu" : undefined}
        aria-expanded={chats.length ? !!anchor : undefined}
        onClick={(e) => (chats.length ? setAnchor(anchor ? undefined : e.currentTarget) : open())}
      >
        <MessageCircleQuestionMark />
      </button>
      {anchor && (
        <ActionMenu
          anchor={anchor}
          align="end"
          label="Side chats"
          items={items}
          onClose={() => setAnchor(undefined)}
        />
      )}
    </>
  );
}

export function SideChatHead({
  thread,
  busy,
  bring,
  remove,
  close,
}: {
  thread: Thread;
  busy: boolean;
  bring: () => void;
  remove: () => void;
  close: () => void;
}) {
  return (
    <div className="row chat-head">
      <MessageCircleQuestionMark />
      <strong className="clip fill">{thread.messages.length ? thread.title : "Side chat"}</strong>
      <button
        data-tip="Add to the main thread's next message"
        aria-label="Add to chat"
        disabled={busy || !sideResult(thread)}
        onClick={bring}
      >
        <CornerUpLeft />
      </button>
      {!!thread.messages.length && (
        <button data-tip aria-label="Delete side chat" disabled={busy} onClick={remove}>
          <Trash2 />
        </button>
      )}
      <button data-tip aria-label="Close side chat" onClick={close}>
        <X />
      </button>
    </div>
  );
}

/** Holds the chat beside its parent, and takes the focus when another side chat opens in it. */
export function SideChatPane({ id, children }: { id: string; children: ReactNode }) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => root.current?.querySelector<HTMLElement>(".cm-content")?.focus(), [id]);
  return (
    <aside ref={root} className="pane side-chat" aria-label="Side chat">
      {children}
    </aside>
  );
}
