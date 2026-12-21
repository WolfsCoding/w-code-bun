import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import {
  ArrowDown,
  Brain,
  Check,
  ChevronRight,
  Clipboard,
  FileCode,
  GitFork,
  LoaderCircle,
  PanelRightOpen,
  RotateCcw,
  Terminal,
  X,
} from "lucide-react";
import type { Message, Thread } from "../../../packages/protocol";
import { liveDuration, workDuration } from "./work";

function Copy({ text, title = "Copy message" }: { text: string; title?: string }) {
  const [state, set] = useState("");
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => set(""), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      title={state || title}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          set("Copied");
        } catch {
          set("Unable to copy");
        }
      }}
    >
      {state === "Copied" ? <Check /> : state ? <X /> : <Clipboard />}
    </button>
  );
}
function CodeBlock({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [wrap, toggle] = useState(false);
  const [text, set] = useState("");
  useLayoutEffect(() => set(ref.current?.textContent ?? ""), [children]);
  return (
    <div className="chat-code">
      <div className="row">
        <small className="fill">
          {ref.current?.firstElementChild?.className.replace("language-", "")}
        </small>
        <button onClick={() => toggle(!wrap)}>{wrap ? "Disable line wrap" : "Wrap lines"}</button>
        <Copy text={text} title="Copy code" />
      </div>
      <pre ref={ref} style={{ whiteSpace: wrap ? "pre-wrap" : "pre" }}>
        {children}
      </pre>
    </div>
  );
}

export function projectPath(path: string, root: string) {
  let name = path.replaceAll("\\", "/");
  const prefix = root.replaceAll("\\", "/").replace(/\/$/, "") + "/";
  if (
    name.startsWith(prefix) ||
    (/^[a-z]:/i.test(prefix) && name.toLowerCase().startsWith(prefix.toLowerCase()))
  )
    name = name.slice(prefix.length);
  if (
    !name ||
    name.startsWith("/") ||
    name.startsWith("#") ||
    name.includes(":") ||
    name.split("/").includes("..")
  )
    return;
  return name.replace(/^\.\//, "");
}
type Actions = {
  open: (path: string, line?: number) => void;
  fork: (through?: number) => void;
  root: string;
  onReviewTurn?: (turnId: string) => void;
};
function WorkingTimer({ started }: { started?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(started)) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [started]);
  const elapsed = liveDuration(started, now);
  return <span role="timer">{elapsed ? "Working for " + elapsed : "Working"}</span>;
}

function Work({ message, busy }: { message: Message; busy?: string }) {
  const { steps, providerStatuses } = message;
  const live = !!busy;
  const reasoning = live ? busy === "Thinking" : providerStatuses?.includes("reasoning");
  const marker = reasoning && (
    <div className={live ? "chat-status chat-thinking" : "chat-status"}>
      <Brain />
      {live ? "Thinking" : "Thought"}
    </div>
  );
  const timer = live && <WorkingTimer key={message.createdAt} started={message.createdAt} />;
  if (!steps?.length) {
    if (live)
      return (
        <>
          <div className="chat-working">{timer}</div>
          {marker}
        </>
      );
    if (!reasoning) return null;
  }
  const duration = workDuration(message);
  return (
    <details className="chat-work" key={live ? "active" : "done"} open={live}>
      <summary>
        {live ? timer : duration ? "Worked for " + duration : "Worked"}
        <ChevronRight />
      </summary>
      <div>
        {!live && marker}
        {steps?.map((step) => (
          <details key={step.id} className="chat-step">
            <summary className={step.status === "failed" ? "failed" : ""}>
              {step.status === "running" && live ? (
                <LoaderCircle className="spin" />
              ) : step.name === "Command" || step.id.startsWith("workspace-preparation:") ? (
                <Terminal />
              ) : (
                <FileCode />
              )}
              <span>{step.name}</span>
              <span className="clip fill">{step.detail}</span>
              {step.status === "failed" ? "Failed" : step.status === "interrupted" ? "Interrupted" : ""}
              <ChevronRight />
            </summary>
            <pre>{[step.detail, step.output].filter(Boolean).join("\n") || step.status}</pre>
          </details>
        ))}
        {live && marker}
      </div>
    </details>
  );
}
const Row = memo(function Row({
  m,
  index,
  busy,
  actions,
  reuse,
}: {
  m: Message;
  index: number;
  busy?: string;
  actions: Actions;
  reuse: (text: string, before?: number) => void;
}) {
  const { root, open, onReviewTurn } = actions;
  const [expand, toggle] = useState(false);
  const changes = new Map(
    m.steps
      ?.filter((s) => s.status === "completed")
      .flatMap((s) => s.changes ?? [])
      .map((c) => [c.path, c.kind]),
  );
  const review = m.turnId && m.finishedAt && onReviewTurn ? () => onReviewTurn(m.turnId!) : undefined;
  if (m.role === "error")
    return (
      <div className="chat-error">
        <span>{m.text}</span>
        <button onClick={() => reuse("", index)} title="Restore prompt">
          <RotateCcw />
        </button>
      </div>
    );
  const user = m.role === "user";
  const long = user && (m.text.length > 750 || m.text.split("\n").length > 8);
  return (
    <article className={user ? "chat-user" : "chat-agent"}>
      {!user && <Work message={m} busy={busy} />}
      {user ? (
        <div className="chat-bubble">
          {m.plan && <small>Plan</small>}
          {m.files?.map((file, i) => (
            <div className="row" key={i}>
              <FileCode />
              {file}
            </div>
          ))}
          <div className={long && !expand ? "folded" : ""}>{m.text}</div>
          {long && (
            <button onClick={() => toggle(!expand)}>{expand ? "Show less" : "Show full message"}</button>
          )}
        </div>
      ) : (
        m.text && (
          <div className="answer">
            <Markdown
              skipHtml
              components={{
                pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
                img: ({ alt }) => <span>{alt}</span>,
                a: ({ children, href }) => {
                  if (href && /^https?:\/\//i.test(href))
                    return (
                      <a target="_blank" rel="noopener noreferrer" href={href}>
                        {children}
                      </a>
                    );
                  let raw = href ?? "";
                  try {
                    raw = decodeURIComponent(raw);
                  } catch {
                    return <span>{children}</span>;
                  }
                  const suffix = raw.match(/:(\d+)(?::\d+)?$/);
                  const path = projectPath(suffix ? raw.slice(0, -suffix[0].length) : raw, root);
                  return path ? (
                    <button
                      className="chat-link"
                      onClick={() => open(path, suffix ? Number(suffix[1]) : undefined)}
                    >
                      {children}
                    </button>
                  ) : (
                    <span>{children}</span>
                  );
                },
              }}
            >
              {m.text}
            </Markdown>
          </div>
        )
      )}
      {changes.size > 0 && (
        <details className="chat-changes" open>
          <summary>
            {changes.size} file{changes.size !== 1 ? "s" : ""} changed
            <ChevronRight />
          </summary>
          {Array.from(changes, ([path, kind]) => {
            const relative = projectPath(path, root);
            return (
              <button
                key={path}
                disabled={(!relative || kind === "delete") && !review}
                onClick={() => (relative && kind !== "delete" ? open(relative) : review?.())}
              >
                <span className="clip">{relative || path}</span>
                <small>{kind}</small>
              </button>
            );
          })}
        </details>
      )}
      {!busy && (
        <div className="chat-meta">
          {m.createdAt && (
            <time>
              {new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </time>
          )}
          {m.usage && (
            <span title={m.usage.input + " input · " + m.usage.output + " output"}>
              {(m.usage.input + m.usage.output).toLocaleString()} tokens
            </span>
          )}
          <Copy text={m.text} />
          {user ? (
            <button title="Use in draft" onClick={() => reuse(m.text)}>
              <RotateCcw />
            </button>
          ) : (
            <button title="Fork from here" onClick={() => actions.fork(index)}>
              <GitFork />
            </button>
          )}
          {review && (
            <button title="Review turn" onClick={review}>
              <PanelRightOpen />
            </button>
          )}
        </div>
      )}
    </article>
  );
});

export function Timeline({
  thread,
  busy,
  actions,
  reuse,
  atEnd,
}: {
  thread: Thread;
  busy: string;
  actions: Actions;
  reuse: (text: string, before?: number) => void;
  atEnd: boolean;
}) {
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(atEnd);
  const [away, setAway] = useState(!atEnd);
  const [count, show] = useState(atEnd ? 80 : Infinity);
  const start = Math.max(0, thread.messages.length - count);
  function bottom() {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
    pinned.current = true;
    setAway(false);
  }
  useLayoutEffect(() => {
    if (pinned.current) bottom();
  }, [thread.messages, busy]);
  useEffect(() => {
    const el = log.current!;
    const observer = new ResizeObserver(() => {
      if (pinned.current) bottom();
      else if (el.scrollHeight <= el.clientHeight) setAway(false);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="chat-stream fill">
      <div
        className="chat-log scroll"
        ref={log}
        role="log"
        aria-label="Conversation"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 52;
          setAway(!pinned.current);
        }}
      >
        {start > 0 && (
          <button
            className="earlier"
            onClick={() => {
              const el = log.current!;
              const before = el.scrollHeight;
              show(count + 80);
              requestAnimationFrame(() => {
                el.scrollTop += el.scrollHeight - before;
              });
            }}
          >
            Load earlier messages
          </button>
        )}
        {thread.messages.slice(start).map((m, i) => (
          <Row
            key={start + i}
            m={m}
            index={start + i}
            busy={start + i === thread.messages.length - 1 ? busy : undefined}
            actions={actions}
            reuse={reuse}
          />
        ))}
        {(busy === "Needs approval" || busy === "Waiting for input") && (
          <div className="chat-status" role="status">
            <LoaderCircle className="spin" />
            {busy}
          </div>
        )}
      </div>
      {away && (
        <button className="chat-bottom" title="Scroll to bottom" onClick={bottom}>
          <ArrowDown />
        </button>
      )}
    </div>
  );
}
