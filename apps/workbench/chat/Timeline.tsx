import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import {
  ArrowDown,
  Check,
  ChevronRight,
  Clipboard,
  FileCode,
  GitFork,
  LoaderCircle,
  PanelRightOpen,
  RotateCcw,
  X,
} from "lucide-react";
import type { Message, Thread } from "../../../packages/protocol";
import type { ToolStep } from "../../../packages/agents";
import {
  canFoldWork,
  commandFailure,
  commandText,
  isPreparation,
  liveDuration,
  runningCommand,
  stepDetails,
  workDuration,
} from "./work";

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

// wc-threads uses 16px activity icons and a smaller arrow on fold headings.
const workIcons = {
  command: "m4 6 6 6-6 6m9 0h7",
  failed: "M12 8v5m0 3v.1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
  tool: "M14 6a5 5 0 0 0-5 7l-6 6 2 2 6-6a5 5 0 0 0 7-5l-3 3-4-4z",
  thinking:
    "M12 5a4 4 0 0 0-7 3 5 5 0 0 0-1 8 4 4 0 0 0 8 3V5a4 4 0 0 1 7 3 5 5 0 0 1 1 8 4 4 0 0 1-8 3M5 8l2 1m12-1-2 1M9 14l3-3 3 3",
};
function WorkIcon({ name }: { name: keyof typeof workIcons }) {
  return (
    <svg className="chat-work-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={workIcons[name]} />
    </svg>
  );
}

function Step({ step, live }: { step: ToolStep; live: boolean }) {
  const details = stepDetails(step);
  const command = ["Command", "Bash", "PowerShell"].includes(step.name) && !isPreparation(step);
  const running = live && step.status === "running";
  const failed = step.status === "failed";
  const display = command ? commandText(step.detail ?? "") : "";
  const label = command ? (
    <>
      <WorkIcon name={failed ? "failed" : "command"} />
      {failed && <span className="chat-command-status">{commandFailure(step.exitCode)}</span>}
      <span className="clip fill">{running ? runningCommand(display) : display || step.name}</span>
    </>
  ) : (
    <>
      {failed ? (
        <WorkIcon name="failed" />
      ) : running ? (
        <LoaderCircle className="spin" />
      ) : isPreparation(step) ? (
        <WorkIcon name="command" />
      ) : (
        <FileCode />
      )}
      <span>{step.name}</span>
      {step.detail && <span className="clip fill">{step.detail}</span>}
      {step.status === "failed" ? "Failed" : step.status === "interrupted" ? "Interrupted" : ""}
    </>
  );
  const rowClass = failed ? "chat-activity failed" : "chat-activity";
  const title = step.status === "interrupted" ? "Interrupted" : undefined;
  if (!details)
    return (
      <div className={"chat-step " + rowClass} title={title ?? step.output}>
        {label}
      </div>
    );
  return (
    <details className="chat-step">
      <summary className={rowClass} title={title}>
        {label}
        <ChevronRight />
      </summary>
      <pre>{details}</pre>
    </details>
  );
}

function Work({ message, live, latestEnd }: { message: Message; live: boolean; latestEnd?: Message }) {
  // Provider markers belong to turn history. Only real steps create transcript work.
  const { steps } = message;
  const list = steps?.length ? (
    <div className="chat-work-list">
      {steps.map((step) => (
        <Step key={step.id} step={step} live={live} />
      ))}
    </div>
  ) : null;
  if (live)
    return (
      <>
        <div className="chat-working">
          <WorkingTimer key={message.createdAt} started={message.createdAt} />
        </div>
        {list}
      </>
    );
  if (!list || !canFoldWork(message, latestEnd)) return list;
  const duration = workDuration(message);
  return (
    <details className="chat-work">
      <summary>
        {duration ? "Worked for " + duration : "Worked"}
        <ChevronRight />
      </summary>
      {list}
    </details>
  );
}
const Row = memo(function Row({
  m,
  index,
  busy,
  latestEnd,
  actions,
  reuse,
}: {
  m: Message;
  index: number;
  busy?: string;
  latestEnd?: Message;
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
  if (m.role === "error") {
    // Older snapshots only recorded the terminal text.
    const stopped = m.stoppedByUser ?? m.text === "Stopped";
    return (
      <div className={"chat-error chat-activity " + (stopped ? "chat-stopped" : "failed")}>
        <WorkIcon name={stopped ? "tool" : "failed"} />
        <span>{stopped ? "Stopped" : "Failed"}</span>
        <span className="fill">{stopped ? "Stopped by user" : m.text}</span>
        <button onClick={() => reuse("", index)} title="Restore prompt">
          <RotateCcw />
        </button>
      </div>
    );
  }
  const user = m.role === "user";
  const stepsOnly = !busy && !m.text && m.steps?.length && !changes.size;
  const long = user && (m.text.length > 750 || m.text.split("\n").length > 8);
  return (
    <article className={user ? "chat-user" : stepsOnly ? "chat-agent chat-steps-only" : "chat-agent"}>
      {!user && <Work message={m} live={!!busy} latestEnd={latestEnd} />}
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
      {busy &&
        busy !== "Streaming…" &&
        busy !== "Needs approval" &&
        busy !== "Waiting for input" &&
        !m.steps?.some((step) => step.status === "running") && (
          <div className="chat-status chat-thinking">
            <WorkIcon name="thinking" />
            Thinking
          </div>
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
  const visible = thread.messages.slice(start);
  const lastPrompt = visible.findLastIndex((m) => m.role === "user");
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
        {visible.map((m, i) => (
          <Row
            key={start + i}
            m={m}
            index={start + i}
            busy={start + i === thread.messages.length - 1 ? busy : undefined}
            latestEnd={i > lastPrompt ? visible.at(-1) : undefined}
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
