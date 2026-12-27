import { createContext, use, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import { MessagesSquare, RefreshCw, X } from "@w-code/icons";
import type { LinkedThread } from "@w-code/contracts";
import type { Machine } from "@w-code/remote/types";
import { call } from "../app/api";
import { alternateClick } from "../threads/sideChats";
import { usePreferences } from "../settings/context";
import "./linkedThreads.css";

export type LinkedSelection = { machine: Machine; thread: LinkedThread };
export const OpenLinkedThread = createContext<(item: LinkedSelection, alternate: boolean) => void>(
  () => {},
);

/** Ask only when the user expands a machine. This may start an SSH or WSL connection. */
export function LinkedThreads({ machine }: { machine: Machine }) {
  const [shown, show] = useState(false);
  const [threads, list] = useState<LinkedThread[]>();
  const [failure, fail] = useState("");
  const open = use(OpenLinkedThread);
  useEffect(() => {
    if (!shown) return;
    let active = true;
    list(undefined);
    fail("");
    call("linkedThreads", null, machine.id).then(
      (items) => active && list(items),
      (error) => active && fail(error.message),
    );
    return () => {
      active = false;
    };
  }, [shown, machine.id]);
  return (
    <div className="wc-linked">
      <button aria-expanded={shown} onClick={() => show(!shown)}>
        <MessagesSquare /> Threads on {machine.label}
      </button>
      {shown && (
        <div className="scroll">
          {failure ? (
            <p role="alert">{failure}</p>
          ) : !threads ? (
            <p role="status">Loading threads…</p>
          ) : !threads.length ? (
            <p>No threads yet.</p>
          ) : (
            threads.map((thread) => (
              <button
                key={thread.id}
                onClick={(e) => open({ machine, thread }, alternateClick(e))}
                onAuxClick={(e) => {
                  if (e.button === 1) open({ machine, thread }, true);
                }}
              >
                <span className="clip">{thread.title}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/** No local file handlers, tool actions, embedded images or composer for a remote transcript. */
export function LinkedConversation({ item, close }: { item: LinkedSelection; close: () => void }) {
  const { machine, thread } = item;
  const { openAtLastMessage } = usePreferences();
  const [data, set] = useState<LinkedThread>();
  const [failure, fail] = useState("");
  const [revision, refresh] = useState(0);
  const log = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function read() {
      try {
        const [next] = await call("linkedThreads", thread.id, machine.id);
        if (!active) return;
        if (!next) throw Error("This thread is no longer available.");
        set(next);
        fail("");
        if (next.running) timer = window.setTimeout(read, 3000);
      } catch (error) {
        if (active) fail((error as Error).message);
      }
    }
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [machine.id, thread.id, revision]);
  useEffect(() => {
    if (!log.current || !data || opened.current) return;
    opened.current = true;
    const last = log.current.querySelectorAll<HTMLElement>('[data-role="user"]');
    log.current.scrollTop =
      openAtLastMessage && last.length ? last[last.length - 1].offsetTop : log.current.scrollHeight;
  }, [data, openAtLastMessage]);
  return (
    <section className="agent-chat th-linked" aria-label="Linked thread">
      <div className="row chat-head">
        <strong className="fill clip">{data?.title ?? thread.title}</strong>
        <button data-tip aria-label="Refresh thread" onClick={() => refresh(revision + 1)}>
          <RefreshCw />
        </button>
        <button autoFocus data-tip aria-label="Close linked thread" onClick={close}>
          <X />
        </button>
      </div>
      <div className="muted">{machine.label} · Read only</div>
      {failure && <p role="alert">{failure}</p>}
      {!data && !failure && <p role="status">Loading thread…</p>}
      <div ref={log} className="scroll fill">
        {data?.messages?.map(({ role, text }, index) => (
          <div key={index} data-role={role}>
            {role === "assistant" ? (
              <Markdown disallowedElements={["img", "a"]} unwrapDisallowed>
                {text}
              </Markdown>
            ) : (
              text
            )}
          </div>
        ))}
        {data?.running && <p role="status">Working…</p>}
      </div>
    </section>
  );
}
