import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { CliRun } from "@w-code/agents/clis";
import { call } from "../app/api";
import { t } from "../i18n";
import { TextField } from "../ui/TextField";
import "../settings/providers.css";

const LINK = /(https:\/\/[^\s"'<>]+)/;
const stateText = { running: "Running…", done: "Done.", failed: "Failed." };

/** What a command for a CLI printed, with a field while it reads what the user types. */
export function CliOutput({ run, reply }: { run: CliRun; reply: (line: string) => void }) {
  const [line, setLine] = useState("");
  const log = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    log.current!.scrollTop = log.current!.scrollHeight;
  }, [run.output]);
  function send(e: FormEvent) {
    e.preventDefault();
    if (!line.trim()) return;
    reply(line.trim());
    setLine("");
  }
  return (
    <section className="cli-run" aria-label={t(run.label)}>
      <h3>
        {t(run.label)}{" "}
        <small role="status">{run.problem ? t(run.problem) : t(stateText[run.status])}</small>
      </h3>
      <pre ref={log} tabIndex={0} aria-label={t("Output")}>
        {run.output.split(LINK).map((part, i) =>
          i % 2 ? (
            <a key={i} href={part} target="_blank" rel="noopener noreferrer">
              {part}
            </a>
          ) : (
            part
          ),
        )}
      </pre>
      {run.status === "running" && run.input && (
        <form onSubmit={send}>
          <TextField
            size="sm"
            autoComplete="off"
            spellCheck={false}
            aria-label={t("Reply to the command")}
            placeholder={t("Paste a code here if it asks for one")}
            maxLength={4096}
            value={line}
            onChange={(e) => setLine(e.target.value)}
          />
          <button className="pref-action">{t("Send")}</button>
        </form>
      )}
    </section>
  );
}

/**
 * Follows the one command the host can run for a CLI. It goes on when the view closes, so another
 * look at it finds it again. `ended` is called when it is over.
 */
export function useCliRun(ended: (run: CliRun) => void) {
  const [run, setRun] = useState<CliRun>();
  const [failure, setFailure] = useState("");
  const live = useRef(true);
  const done = useRef(ended);
  useLayoutEffect(() => {
    done.current = ended;
  });
  const fail = (error: Error) => {
    if (live.current) setFailure(error.message);
  };
  async function follow(first: CliRun | null) {
    let next = first;
    while (live.current && next) {
      setRun(next);
      if (next.status !== "running") {
        done.current(next);
        return next;
      }
      next = await call("cliRun", next.version);
    }
  }
  useEffect(() => {
    live.current = true;
    call("cliRun", 0)
      .then((last) => follow(last?.status === "running" ? last : null))
      .catch(fail);
    return () => {
      live.current = false;
    };
  }, []);
  return {
    run,
    failure,
    fail,
    /** Runs a command and resolves with its end, or with nothing when it did not start. */
    async start(account: string, command: string) {
      setFailure("");
      try {
        await call("runCli", account, command);
        return await follow(await call("cliRun", 0));
      } catch (error) {
        fail(error as Error);
      }
    },
    reply: (line: string) => void call("answerCli", line).catch(fail),
    stop: () => void call("stopCli").catch(fail),
  };
}
