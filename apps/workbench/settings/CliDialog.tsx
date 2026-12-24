import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { accountName } from "../../../packages/agents/accounts";
import type { CliInfo, CliRun } from "../../../packages/agents/clis";
import { providerInfo } from "../../../packages/agents/providers";
import type { ShownAccount } from "../agents/accounts";
import { call } from "../app/api";
import { Modal } from "../ui/dialogs";

const LINK = /(https:\/\/[^\s"'<>]+)/;
const stateText = { running: "Running…", done: "Done.", failed: "Failed." };

type RunProps = { run: CliRun; reply: (line: string) => void };
function Output({ run, reply }: RunProps) {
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
    <section className="cli-run" aria-label={run.label}>
      <h3>
        {run.label} <small role="status">{run.problem ?? stateText[run.status]}</small>
      </h3>
      <pre ref={log} tabIndex={0} aria-label="Output">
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
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            aria-label="Reply to the command"
            placeholder="Paste a code here if it asks for one"
            maxLength={4096}
            value={line}
            onChange={(e) => setLine(e.target.value)}
          />
          <button className="pref-action">Send</button>
        </form>
      )}
    </section>
  );
}

type Props = {
  account: ShownAccount;
  info: CliInfo;
  /** Called once a command ended, as it can change everything about the account. */
  ended: () => void;
  close: () => void;
};
/** Installs, updates and signs in to the CLI of one account. Nothing starts without a click. */
export function CliDialog({ account, info, ended, close }: Props) {
  const [run, setRun] = useState<CliRun>();
  const [failure, setFailure] = useState("");
  const live = useRef(true);
  const name = accountName(account);
  const running = run?.status === "running";
  const fail = (error: Error) => live.current && setFailure(error.message);

  async function follow(first: CliRun | null) {
    let next = first;
    while (live.current && next) {
      setRun(next);
      if (next.status !== "running") return ended();
      next = await call("cliRun", next.version);
    }
  }
  useEffect(() => {
    live.current = true;
    // A command goes on when the dialog closes, so another look at it finds it again.
    call("cliRun", 0)
      .then((last) => follow(last?.status === "running" ? last : null))
      .catch(fail);
    return () => {
      live.current = false;
    };
  }, []);
  function start(command: string) {
    setFailure("");
    call("runCli", account.id, command)
      .then(() => call("cliRun", 0))
      .then(follow)
      .catch(fail);
  }
  const shown = info.actions.filter(
    ({ kind }) =>
      !(kind === "signIn" && info.signedIn === true) && !(kind === "signOut" && info.signedIn === false),
  );
  return (
    <Modal
      label={`${name} CLI`}
      className="wc-confirm pj-action mcp-dialog"
      dismissable={false}
      close={close}
    >
      <div className="wc-confirm-copy">
        <h2>{name} CLI</h2>
        <p>
          W Code Bun runs these commands on this computer with your permissions. Each one starts only
          when you click its button.
        </p>
      </div>
      <div className="pj-picker-body cli-body">
        {run && <Output run={run} reply={(line) => void call("answerCli", line).catch(fail)} />}
        {failure && <p role="alert">{failure}</p>}
        {!running &&
          shown.map(({ kind, label, command, source, folder }) => (
            <section key={command} className="cli-action">
              <button className="pref-action" onClick={() => start(command)}>
                {kind === "update" && info.latest ? `${label} to ${info.latest}` : label}
              </button>
              <code>{command}</code>
              <small>
                From {source}
                {folder && `, with ${folder}`}
                {kind === "update" &&
                  `. It updates ${providerInfo[account.provider].name} for every account. Close it in your terminals first.`}
              </small>
            </section>
          ))}
        {!running && !shown.length && <p>There is nothing to run for this account.</p>}
      </div>
      <div className="wc-confirm-actions">
        {running && (
          <button className="wc-danger" onClick={() => void call("stopCli").catch(fail)}>
            Stop
          </button>
        )}
        <button data-initial-focus onClick={close}>
          Close
        </button>
      </div>
    </Modal>
  );
}
