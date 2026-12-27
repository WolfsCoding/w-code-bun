import { useEffect, useMemo, useState } from "react";
import { CircleAlert, CircleCheck, MessageCircleQuestionMark, X } from "@w-code/icons";
import { Disconnected } from "../app/connection";

/** How a thread's turn went on: it is done, it stopped by itself, or it asks the user something. */
export type ThreadNews = "done" | "failed" | "asks";
type Notice = {
  id: string;
  /** The thread's title. The text goes on where it ends. */
  title?: string;
  text: string;
  /** Goes away by itself. */
  brief: boolean;
  error?: boolean;
  thread?: string;
  news?: ThreadNews;
};

const BRIEF = 4800;

/** The notices in the corner. An error stays until the user closes it. */
export function useNotices() {
  const [list, set] = useState<Notice[]>([]);
  const actions = useMemo(() => {
    function add(notice: Omit<Notice, "id">) {
      // The same words, or older news of the same thread, are not worth a second notice.
      const same = (old: Notice) =>
        notice.thread ? old.thread === notice.thread : !old.thread && old.text === notice.text;
      set((old) => [...old.filter((item) => !same(item)), { ...notice, id: crypto.randomUUID() }]);
    }
    return {
      notify(text: string) {
        if (text) add({ text, brief: true });
      },
      report(error: unknown) {
        const text = error instanceof Error ? error.message : String(error);
        // The message box says for how long the connection is gone.
        add({ text, error: true, brief: error instanceof Disconnected });
      },
      /** News of a thread the user is not looking at. */
      tell(thread: string, title: string, text: string, news: ThreadNews) {
        add({ thread, title, text, news, error: news === "failed", brief: news === "done" });
      },
      close(done: (notice: Notice) => boolean) {
        set((old) => (old.some(done) ? old.filter((item) => !done(item)) : old));
      },
    };
  }, []);
  return { list, ...actions };
}

function NoticeCard({
  notice: { title, text, brief, error, news },
  open,
  close,
}: {
  notice: Notice;
  open?: () => void;
  close: () => void;
}) {
  const [held, hold] = useState(false);
  useEffect(() => {
    if (!brief || held) return;
    const timer = setTimeout(close, BRIEF);
    return () => clearTimeout(timer);
  }, [brief, held]);
  const Icon = news === "asks" ? MessageCircleQuestionMark : news === "done" ? CircleCheck : CircleAlert;
  return (
    <div
      className="popup notice"
      role={error ? "alert" : "status"}
      data-tone={error ? "error" : news}
      onPointerEnter={() => hold(true)}
      onPointerLeave={() => hold(false)}
    >
      {(error || news) && <Icon />}
      <div>
        {title && <strong>{title}</strong>}
        <p>{text}</p>
      </div>
      {open && <button onClick={open}>Open thread</button>}
      <button className="notice-close" aria-label="Dismiss" data-tip onClick={close}>
        <X />
      </button>
    </div>
  );
}

export function Notices({
  children,
  notices: { list, close },
  shown,
  asking,
  open,
}: {
  children?: React.ReactNode;
  notices: ReturnType<typeof useNotices>;
  /** The threads the user sees. News of them is no news. */
  shown: (string | undefined)[];
  /** Whether a thread still waits for an answer. */
  asking: (thread: string) => boolean;
  open: (thread: string) => void;
}) {
  useEffect(() =>
    close(
      ({ thread, news }) => !!thread && (shown.includes(thread) || (news === "asks" && !asking(thread))),
    ),
  );
  if (!list.length && !children) return null;
  return (
    <div className="notices">
      {children}
      {list.map((notice) => {
        const { id, thread } = notice;
        const remove = () => close((item) => item.id === id);
        return (
          <NoticeCard
            key={id}
            notice={notice}
            close={remove}
            open={
              thread
                ? () => {
                    remove();
                    open(thread);
                  }
                : undefined
            }
          />
        );
      })}
    </div>
  );
}
