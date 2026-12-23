import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { accountName, type AccountInput } from "../../../packages/agents/accounts";
import { providerInfo, type Provider } from "../../../packages/agents/providers";
import { resolvePreferences } from "../../../packages/preferences";
import { checkAccounts, useAccounts, type ShownAccount } from "../accounts";
import { call } from "../api";
import { forgetModels } from "../chat/useModels";
import { ConfirmDialog } from "../dialogs";
import { AccountDialog } from "./AccountDialog";
import { ModelInput, Row, Switch, type ControlProps } from "./Controls";
import "./providers.css";

const modelKeys: Partial<Record<Provider, "codexModel" | "claudeModel">> = {
  codex: "codexModel",
  claude: "claudeModel",
};

/** What was changed about how the account starts, so a surprising thread can be explained. */
function changes({ binary, args, env, home }: ShownAccount) {
  const count = (list: unknown[], noun: string) =>
    list.length ? `${list.length} ${noun}${list.length === 1 ? "" : "s"}` : "";
  return [binary, home, count(args, "argument"), count(env, "variable")].filter(Boolean).join(" · ");
}
function Status({ account }: { account: ShownAccount }) {
  const { enabled, installed } = account;
  if (!enabled) return <span>Off. No thread can use it.</span>;
  return (
    <span className={installed ? "pref-found" : ""}>{installed ? "CLI detected" : "CLI not found"}</span>
  );
}

type Props = ControlProps & {
  /** Shows the state of each account only. */
  brief?: boolean;
};
export function Providers({ controller, scope, brief }: Props) {
  const accounts = useAccounts();
  const [editing, edit] = useState<{ account?: ShownAccount }>();
  const [removing, remove] = useState<ShownAccount>();
  const [failure, setFailure] = useState("");
  const { stored, write } = controller;
  const prefs = resolvePreferences(stored, scope);
  // Accounts belong to this computer. A project only chooses its default models.
  const manage = !brief && scope === "device";
  async function save(input: AccountInput) {
    await call("saveAccount", input);
    if (input.id !== undefined) forgetModels(input.id);
    await checkAccounts();
  }
  function toggle({ installed: _, ready: __, ...account }: ShownAccount, enabled: boolean) {
    setFailure("");
    save({ ...account, enabled }).catch((error: Error) => setFailure(error.message));
  }
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      {accounts.map((account) => {
        const { id, provider, enabled } = account;
        const name = accountName(account);
        const key = id === provider ? modelKeys[provider] : undefined;
        if (scope === "project" && !key) return null;
        const changed = key && (scope === "project" ? Object.hasOwn(stored.project, key) : !!prefs[key]);
        const details = changes(account);
        return (
          <div key={id} className="pref-provider">
            <img className="provider" alt="" src={"/" + provider + ".svg"} />
            <Row
              id={key ?? "account-" + id}
              title={name}
              description={
                <>
                  {name !== providerInfo[provider].name && providerInfo[provider].name + " · "}
                  <Status account={account} />
                  {details && <span className="pref-changes">{details}</span>}
                </>
              }
              reset={
                changed && !brief
                  ? () => write(scope, { [key]: scope === "project" ? null : "" })
                  : undefined
              }
            >
              {!brief && key && (
                <ModelInput
                  title={providerInfo[provider].name}
                  value={prefs[key]}
                  provider={key === "codexModel" ? "codex" : "claude"}
                  save={(model) => write(scope, { [key]: model })}
                />
              )}
              {manage && (
                <span className="pref-account">
                  <button data-tip aria-label={"Edit " + name} onClick={() => edit({ account })}>
                    <Pencil />
                  </button>
                  {id !== provider && (
                    <button data-tip aria-label={"Remove " + name} onClick={() => remove(account)}>
                      <Trash2 />
                    </button>
                  )}
                  <Switch
                    title={"Use " + name}
                    value={enabled}
                    update={(enabled) => toggle(account, enabled)}
                  />
                </span>
              )}
            </Row>
          </div>
        );
      })}
      {manage && (
        <Row
          id="account-add"
          title="Add an account"
          description="Use a provider with a second sign-in, such as one for work. It gets its own usage limits and its own entry in the model picker."
        >
          <button className="pref-action" onClick={() => edit({})}>
            <Plus />
            Add account…
          </button>
        </Row>
      )}
      {editing && (
        <AccountDialog
          account={editing.account}
          others={accounts.filter(({ id }) => id !== editing.account?.id)}
          save={save}
          close={() => edit(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          dialog={{
            title: `Remove ${accountName(removing)}?`,
            description:
              (removing.home
                ? `Its saved secrets are deleted. The folder ${removing.home} stays.`
                : "Its sign-in, saved secrets and the agent's own copies of its sessions are deleted.") +
              " Its threads stay and need another account to go on.",
            confirmLabel: "Remove account",
            destructive: true,
            onConfirm: async () => {
              await call("removeAccount", removing.id);
              await checkAccounts();
            },
          }}
          close={() => remove(undefined)}
        />
      )}
    </>
  );
}
