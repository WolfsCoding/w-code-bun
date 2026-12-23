import { useEffect, useRef, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { accountName, type AccountInput } from "../../../packages/agents/accounts";
import type { CliInfo } from "../../../packages/agents/clis";
import { providerInfo, type Provider } from "../../../packages/agents/providers";
import { resolvePreferences } from "../../../packages/preferences";
import { checkAccounts, useAccounts, type ShownAccount } from "../accounts";
import { call } from "../api";
import { forgetModels } from "../chat/useModels";
import { ConfirmDialog } from "../dialogs";
import { AccountDialog } from "./AccountDialog";
import { CliDialog } from "./CliDialog";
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
function Status({ account, info }: { account: ShownAccount; info?: CliInfo }) {
  const { enabled, installed } = account;
  if (!enabled) return <span>Off. No thread can use it.</span>;
  const { version, latest, signedIn, user } = info ?? {};
  const facts = [
    version,
    signedIn === true
      ? user
        ? "Signed in as " + user
        : "Signed in"
      : signedIn === false && "Not signed in",
    latest && latest + " is available",
  ].filter(Boolean);
  return (
    <>
      <span className={installed ? "pref-found" : ""}>
        {installed ? "CLI detected" : "CLI not found"}
      </span>
      {facts.length > 0 && " · " + facts.join(" · ")}
    </>
  );
}
/** Asks the CLI of every account that is on for its version and sign-in, while `wanted`. */
function useCliInfo(accounts: ShownAccount[], wanted: boolean) {
  const [infos, setInfos] = useState<Record<string, CliInfo>>({});
  const live = useRef(true);
  const load = (id: string) =>
    call("cliInfo", id).then(
      (info) => live.current && setInfos((all) => ({ ...all, [id]: info })),
      () => {}, // The row still says whether the CLI was found.
    );
  const asked = JSON.stringify(
    wanted
      ? accounts
          .filter(({ enabled }) => enabled)
          .map(({ id, installed, binary, home }) => [id, installed, binary, home])
      : [],
  );
  useEffect(() => {
    live.current = true;
    for (const [id] of JSON.parse(asked) as [string][]) void load(id);
    return () => {
      live.current = false;
    };
  }, [asked]);
  return { infos, load };
}
function cliLabel({ signedIn, latest, actions }: CliInfo) {
  if (actions.some(({ kind }) => kind === "install")) return "Install…";
  if (signedIn === false) return "Sign in…";
  return latest ? "Update…" : "CLI…";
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
  const { infos, load } = useCliInfo(accounts, manage);
  const [opened, openCli] = useState<ShownAccount>();
  async function save(input: AccountInput) {
    await call("saveAccount", input);
    if (input.id !== undefined) forgetModels(input.id);
    await checkAccounts();
  }
  // One program serves all accounts of a provider, and a sign-in decides the models.
  function cliEnded({ provider }: ShownAccount) {
    for (const account of accounts)
      if (account.provider === provider) {
        forgetModels(account.id);
        if (account.enabled) void load(account.id);
      }
    checkAccounts().catch((error: Error) => setFailure(error.message));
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
                  <Status account={account} info={infos[id]} />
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
                  {enabled && !!infos[id]?.actions.length && (
                    <button
                      className="pref-action"
                      aria-label={`${cliLabel(infos[id])} ${name}`}
                      onClick={() => openCli(account)}
                    >
                      {cliLabel(infos[id])}
                    </button>
                  )}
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
          title="Add an account or agent"
          description="Use Codex or Claude Code with a second sign-in, such as one for work, with its own usage limits and entry in the model picker. Or add any other agent that speaks the Agent Client Protocol (ACP)."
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
      {opened && infos[opened.id] && (
        <CliDialog
          account={opened}
          info={infos[opened.id]}
          ended={() => cliEnded(opened)}
          close={() => openCli(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          dialog={{
            title: `Remove ${accountName(removing)}?`,
            description:
              (providerInfo[removing.provider].custom
                ? "Its saved secrets are deleted. The program and what it saved itself stay."
                : removing.home
                  ? `Its saved secrets are deleted. The folder ${removing.home} stays.`
                  : "Its sign-in, saved secrets and the agent's own copies of its sessions are deleted.") +
              " Its threads stay and need another account to go on.",
            confirmLabel: providerInfo[removing.provider].custom ? "Remove agent" : "Remove account",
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
