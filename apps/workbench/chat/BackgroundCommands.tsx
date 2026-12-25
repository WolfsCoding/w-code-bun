// Follows the background work banner of T3 Code's ThreadActivityBanners.tsx.
import { useEffect, useState } from "react";
import { ChevronRight, Hourglass, Square, SquareTerminal, UserRound } from "lucide-react";
import type { LeftCommands } from "../../../packages/protocol/background";
import { commandsOf, useLeftCommands } from "../agents/leftCommands";
import { call } from "../app/api";
import { liveDuration } from "./work";

type Command = LeftCommands["commands"][number];
const stateOf = ({ waiting, needsUser }: Command) =>
  needsUser ? "Waiting on you" : waiting ? "Waiting" : "Running";
const icons = { Running: SquareTerminal, Waiting: Hourglass, "Waiting on you": UserRound };

/** What a command wrote last, for as long as someone looks at it. */
function Output({ thread, command }: { thread: string; command: Command }) {
  const [text, show] = useState<string>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const read = async () => {
      const next = await call("commandOutput", thread, command.id).catch(() => undefined);
      if (!live) return;
      if (next !== undefined) show(next);
      timer = setTimeout(read, 1000);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [thread, command.id]);
  return (
    <>
      {command.command && command.description && <pre>{command.command}</pre>}
      {!command.monitor && <pre aria-label="Output">{text?.trimEnd() || "No output yet."}</pre>}
    </>
  );
}

function Row({
  thread,
  command,
  now,
  report,
}: {
  thread: string;
  command: Command;
  now: number;
  report: (error: unknown) => void;
}) {
  const [open, toggle] = useState(false);
  const [stopping, stop] = useState(false);
  const state = stateOf(command);
  const Icon = icons[state];
  const title = command.description || command.command || "Command";
  return (
    <div>
      <div className="row">
        <button className="row fill" aria-expanded={open} onClick={() => toggle(!open)}>
          <Icon aria-hidden />
          <strong>{state}</strong>
          <span className="clip fill">{title}</span>
          <span className="chat-queue-note">
            {stopping ? "Stopping…" : liveDuration(command.started, Math.max(now, command.started))}
          </span>
          <ChevronRight aria-hidden />
        </button>
        <button
          data-tip
          aria-label={"Stop " + title}
          disabled={stopping}
          onClick={() => {
            stop(true);
            call("stopCommand", thread, command.id).catch((error) => {
              stop(false);
              report(error);
            });
          }}
        >
          <Square fill="currentColor" />
        </button>
      </div>
      {open && <Output thread={thread} command={command} />}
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
  const [now, tick] = useState(Date.now);
  const any = commands.length > 0;
  useEffect(() => {
    if (!any) return;
    tick(Date.now());
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [any]);
  if (!any) return null;
  return (
    <section
      className="chat-banner chat-queue chat-subagents chat-commands scroll"
      aria-label="Background commands"
    >
      {commands.map((command) => (
        <Row key={command.id} {...{ thread, command, now, report }} />
      ))}
      <p className="muted">
        {commands.some((command) => command.waiting)
          ? "The agent goes on when what it waits for ends."
          : "The agent is told when a command ends."}{" "}
        Stopping or settling the thread or closing W Code ends{" "}
        {commands.length > 1 ? "all of them" : "it"} too.
      </p>
    </section>
  );
}
