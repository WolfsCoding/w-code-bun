import { accountName } from "@w-code/agents/accounts";
import type { CliInfo } from "@w-code/agents/clis";
import { providerInfo } from "@w-code/agents/providers";
import type { ShownAccount } from "../agents/accounts";
import { CliOutput, useCliRun } from "../agents/CliOutput";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";

type Props = {
  account: ShownAccount;
  info: CliInfo;
  /** Called once a command ended, as it can change everything about the account. */
  ended: () => void;
  close: () => void;
};
/** Installs, updates and signs in to the CLI of one account. Nothing starts without a click. */
export function CliDialog({ account, info, ended, close }: Props) {
  const { run, failure, start, reply, stop } = useCliRun(ended);
  const name = accountName(account);
  const running = run?.status === "running";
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
        {run && <CliOutput run={run} reply={reply} />}
        {failure && <p role="alert">{failure}</p>}
        {!running &&
          shown.map(({ kind, label, command, source, folder }) => (
            <section key={command} className="cli-action">
              <button className="pref-action" onClick={() => void start(account.id, command)}>
                {kind === "update" && info.latest ? `${label} to ${info.latest}` : label}
              </button>
              <code>{command}</code>
              <small>
                From {source}
                {folder && `, with ${folder}`}
                {kind === "update" &&
                  !account.registry &&
                  `. It updates ${providerInfo[account.provider].name} for every account. Close it in your terminals first.`}
              </small>
            </section>
          ))}
        {!running && !shown.length && <p>There is nothing to run for this account.</p>}
      </div>
      <DialogActions>
        {running && (
          <DialogButton variant="danger" onClick={stop}>
            Stop
          </DialogButton>
        )}
        <DialogButton data-initial-focus onClick={close}>
          Close
        </DialogButton>
      </DialogActions>
    </Modal>
  );
}
