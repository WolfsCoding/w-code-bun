// Follows T3 Code's ThreadNow line, with a separate Stop for each command.
import { useEffect, useId, useState } from "react";
import { Terminal, UserRound } from "@w-code/icons";
import type { LeftCommands } from "@w-code/contracts/background";
import { commandsOf, useLeftCommands } from "../agents/leftCommands";
import { call } from "../app/api";
import { grown } from "./reply/grown";
import { Highlighted } from "./reply/Highlighted";
import { liveDuration } from "./work";

type Command = LeftCommands["commands"][number];
const stateOf = ({ waiting, needsUser }: Command) =>
  needsUser ? "Waiting on you" : waiting ? "Waiting" : "Running";

function followOutput(section: HTMLElement) {
  const observer = new ResizeObserver(() => grown(section));
  observer.observe(section);
  return () => observer.disconnect();
}

function Elapsed({ started }: { started: number }) {
  const [now, tick] = useState(Date.now);
  const elapsed = Math.max(0, now - started);
  const interval = elapsed < 10000 ? 100 : 1000;
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), interval);
    return () => clearInterval(timer);
  }, [interval]);
  return (
    <span role="timer">
      {elapsed < 10000 ? (Math.floor(elapsed / 100) / 10).toFixed(1) + "s" : liveDuration(started, now)}
    </span>
  );
}

/** What a command wrote last, for as long as someone looks at it. */
function Output({ thread, id }: { thread: string; id: string }) {
  const [text, show] = useState<string>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const read = async () => {
      const next = await call("leftOutput", thread, id).catch(() => undefined);
      if (!live) return;
      if (next !== undefined) show(next);
      timer = setTimeout(read, 1000);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [thread, id]);
  return (
    <pre className="chat-output" aria-label="Output">
      {text?.trimEnd() || <em className="muted">No output yet.</em>}
    </pre>
  );
}

function Row({
  thread,
  command,
  report,
}: {
  thread: string;
  command: Command;
  report: (error: unknown) => void;
}) {
  const [open, toggle] = useState(false);
  const [stopping, stop] = useState(false);
  const panel = useId();
  const state = stateOf(command);
  const description = command.description?.trim();
  const code = command.command?.trim();
  const title = description || code || "Command";
  const raw = title === code;
  return (
    <div role="group" aria-label={title}>
      <div className="chat-command-line">
        {command.needsUser ? (
          <UserRound size={14} className="chat-command-attention" />
        ) : (
          <Terminal size={14} />
        )}
        <span className="clip" dir="auto" role={command.needsUser ? "alert" : undefined}>
          {state}
          {command.needsUser ? " " : " · "}
          <span className={command.needsUser ? "chat-command-detail" : undefined}>
            {raw ? <code>{title}</code> : title}
          </span>
        </span>
        <Elapsed started={command.started} />
        <button aria-expanded={open} aria-controls={panel} onClick={() => toggle(!open)}>
          {open ? "Hide" : "Details"}
        </button>
        <button
          aria-label={(stopping ? "Stopping " : "Stop ") + title}
          disabled={stopping}
          onClick={() => {
            stop(true);
            call("stopCommand", thread, command.id).catch((error) => {
              stop(false);
              report(error);
            });
          }}
        >
          {stopping ? "Stopping..." : "Stop"}
        </button>
      </div>
      {open && (
        <div className="chat-command-panel" id={panel}>
          {!raw && <div className="chat-command-title">{title}</div>}
          {(code || !command.monitor) && (
            <div className="chat-shell">
              {code && (
                <div className="chat-shell-command">
                  <span aria-hidden>$</span>
                  <pre className="scroll">
                    <Highlighted text={code} path="command.sh" />
                  </pre>
                </div>
              )}
              {!command.monitor && <Output thread={thread} id={command.id} />}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The commands the agent of this thread left running. */
export function BackgroundCommands({
  thread,
  report,
}: {
  thread: string;
  report: (error: unknown) => void;
}) {
  const commands = commandsOf(useLeftCommands(), thread);
  if (!commands.length) return null;
  return (
    <section ref={followOutput} className="chat-commands" aria-label="Background commands">
      {commands.map((command) => (
        <Row key={command.id} {...{ thread, command, report }} />
      ))}
    </section>
  );
}
