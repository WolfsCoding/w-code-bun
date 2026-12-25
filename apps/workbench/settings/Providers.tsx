import { useEffect, useRef, useState } from "react";
import { Pencil, Plus, Search, Trash2 } from "lucide-react";
import { accountName, type AccountInput } from "../../../packages/agents/accounts";
import type { CliInfo } from "../../../packages/agents/clis";
import { providerInfo, type Provider } from "../../../packages/agents/providers";
import { allowsProvider, isLocked } from "../../../packages/policy";
import { baseline, resolvePreferences } from "../../../packages/preferences";
import { checkAccounts, useAccounts, type ShownAccount } from "../agents/accounts";
import { call } from "../app/api";
import { forgetModels } from "../chat/useModels";
import { ConfirmDialog } from "../ui/dialogs";
import { counted, t } from "../i18n";
import { Held, ManagedBy, notAllowed, usePolicy } from "../policy/Managed";
import { AccountDialog } from "./AccountDialog";
import { CliDialog } from "./CliDialog";
import { ModelInput, Row, Switch, type ControlProps } from "./Controls";
import { ModelsDialog } from "./ModelsDialog";
import { RegistryDialog } from "./RegistryDialog";
import "./providers.css";

const modelKeys: Partial<Record<Provider, "codexModel" | "claudeModel">> = {
  codex: "codexModel",
  claude: "claudeModel",
};

/** What was changed about how the account starts, so a surprising thread can be explained. */
function changes({ binary, args, env, home }: ShownAccount) {
  return [
    binary,
    home,
    args.length && counted(args.length, "{count} argument", "{count} arguments"),
    env.length && counted(env.length, "{count} variable", "{count} variables"),
  ]
    .filter(Boolean)
    .join(" · ");
}
function Status({ account, info }: { account: ShownAccount; info?: CliInfo }) {
  const { enabled, installed, provider } = account;
  const policy = usePolicy();
  if (!allowsProvider(policy, provider)) return <span>{notAllowed(policy!)}</span>;
  if (!enabled) return <span>{t("Off. No thread can use it.")}</span>;
  const { version, latest, signedIn, user } = info ?? {};
  const facts = [
    version,
    signedIn === true
      ? user
        ? t("Signed in as {account}", { account: user })
        : t("Signed in")
      : signedIn === false && t("Not signed in"),
    latest && t("{version} is available", { version: latest }),
  ].filter(Boolean);
  return (
    <>
      <span className={installed ? "pref-found" : ""}>
        {installed ? t("CLI detected") : t("CLI not found")}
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
  if (actions.some(({ kind }) => kind === "install")) return t("Install…");
  if (signedIn === false) return t("Sign in…");
  return latest ? t("Update…") : t("CLI…");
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
  const { policy } = stored;
  const base = baseline(policy);
  const prefs = resolvePreferences(stored, scope);
  // Accounts belong to this computer. A project only chooses its default models.
  const manage = !brief && scope === "device";
  const { infos, load } = useCliInfo(accounts, manage);
  const [opened, openCli] = useState<ShownAccount>();
  const [finding, find] = useState(false);
  const [listing, showModels] = useState<ShownAccount>();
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
        const allowed = allowsProvider(policy, provider);
        const locked = !!key && isLocked(policy, key);
        const changed =
          key &&
          !locked &&
          (scope === "project" ? Object.hasOwn(stored.project, key) : prefs[key] !== base[key]);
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
                  {policy && locked && !brief && <ManagedBy policy={policy} />}
                </>
              }
              reset={
                changed && !brief
                  ? () => write(scope, { [key]: scope === "project" ? null : base[key] })
                  : undefined
              }
            >
              {!brief && key && (
                <Held when={locked || !allowed}>
                  <ModelInput
                    title={providerInfo[provider].name}
                    value={prefs[key]}
                    provider={key === "codexModel" ? "codex" : "claude"}
                    save={(model) => write(scope, { [key]: model })}
                  />
                </Held>
              )}
              {manage && allowed && (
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
                  {enabled && modelKeys[provider] && (
                    <button
                      className="pref-action"
                      aria-label={`${t("Models…")} ${name}`}
                      onClick={() => showModels(account)}
                    >
                      {t("Models…")}
                    </button>
                  )}
                  <button
                    data-tip
                    aria-label={t("Edit {name}", { name })}
                    onClick={() => edit({ account })}
                  >
                    <Pencil />
                  </button>
                  {id !== provider && (
                    <button
                      data-tip
                      aria-label={t("Remove {name}", { name })}
                      onClick={() => remove(account)}
                    >
                      <Trash2 />
                    </button>
                  )}
                  <Switch
                    title={t("Use {name}", { name })}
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
          title={t("Add an account or agent")}
          description={t(
            "Use Codex or Claude Code with a second sign-in, such as one for work, with its own usage limits and entry in the model picker. Or add any other agent that speaks the Agent Client Protocol (ACP).",
          )}
        >
          {allowsProvider(policy, "acp") && (
            <button className="pref-action" onClick={() => find(true)}>
              <Search />
              {t("Find agents…")}
            </button>
          )}
          <button className="pref-action" onClick={() => edit({})}>
            <Plus />
            {t("Add account…")}
          </button>
        </Row>
      )}
      {finding && (
        <RegistryDialog
          added={() => checkAccounts().catch((error: Error) => setFailure(error.message))}
          close={() => find(false)}
        />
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
      {listing && (
        <ModelsDialog
          account={listing}
          prefs={prefs}
          write={(patch) => write("device", patch)}
          close={() => showModels(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          dialog={{
            title: t("Remove {name}?", { name: accountName(removing) }),
            description:
              (removing.registry
                ? "Its saved secrets and the downloaded program are deleted. What it saved itself stays."
                : providerInfo[removing.provider].custom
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
