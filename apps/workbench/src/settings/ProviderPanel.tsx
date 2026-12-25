import { useEffect, useState } from "react";
import { Plus, RefreshCw } from "@w-code/icons";
import { accountName, type AccountInput } from "@w-code/agents/accounts";
import type { CliRun } from "@w-code/agents/clis";
import { changeAccount, checkAccounts, useAccounts, type ShownAccount } from "../agents/accounts";
import { useCliRun } from "../agents/CliOutput";
import { forgetModels } from "../chat/useModels";
import { t } from "../i18n";
import { usePolicy } from "../policy/Managed";
import { relativeLabel } from "../tasks/model";
import { Button } from "../ui/Button";
import { summary, useCliInfos, versionLabel } from "./AccountStatus";
import { addable, AddProvider, isWaiting } from "./AddProvider";
import { Group, type ControlProps } from "./Controls";
import { CircleArrowUp } from "./icons";
import { ProviderEditor } from "./ProviderEditor";
import { ProviderLogo } from "./ProviderLogo";
import { actionOf, type SetupProps } from "./ProviderSetup";
import "./providers.css";

type ItemProps = { setup: SetupProps; selected: boolean; select: () => void };
/** T3 Code's ProviderInstanceRow. */
function ProviderListRow({ setup, selected, select }: ItemProps) {
  const { account, info, run } = setup;
  const policy = usePolicy();
  const { headline, tone } = summary(account, info, policy);
  const updating = run?.status === "running" && run.label === actionOf(info, "update")?.label;
  return (
    <button
      id={"pref-account-" + account.id}
      aria-current={selected || undefined}
      data-on={account.enabled}
      onClick={select}
    >
      <ProviderLogo account={account} />
      <span>
        <span>
          <strong className="clip">{accountName(account)}</strong>
          {account.enabled && info?.version && (
            <small className="clip">{versionLabel(info.version)}</small>
          )}
          {account.enabled && info?.latest && (
            <>
              <CircleArrowUp />
              <span className="pref-hidden">{t("Update available")}</span>
            </>
          )}
        </span>
        <span data-tone={tone}>
          <span className="clip">{updating ? t("Updating") : headline}</span>
        </span>
      </span>
    </button>
  );
}

function LastChecked({ at }: { at: number }) {
  const [now, setNow] = useState(at);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return t("Checked {time}", { time: relativeLabel(at, Math.max(now, at)) });
}

/** The account that a search result asks for. */
function wanted(target = "") {
  if (target === "codexModel") return "codex";
  if (target === "claudeModel") return "claude";
  return target.startsWith("account-") ? target.slice("account-".length) : undefined;
}

type Props = Pick<ControlProps, "controller"> & {
  /** The setting a search result asked for. */
  target?: string;
};
/** The accounts of every provider next to the settings of one, after T3 Code's ProviderSettingsPanel. */
export function ProviderPanel({ controller, target }: Props) {
  const accounts = useAccounts();
  const policy = usePolicy();
  const [asks, setAsks] = useState(0);
  const { infos, load } = useCliInfos(accounts, asks);
  const [selected, select] = useState(() => wanted(target));
  // One that was just turned off stays in the list until the page is opened again.
  const [kept, keep] = useState(() => [selected]);
  const [adding, add] = useState(false);
  const [failure, setFailure] = useState("");
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(() => Date.now());
  const report = (error: Error) => setFailure(error.message);
  async function check() {
    setFailure("");
    setChecking(true);
    try {
      await checkAccounts();
      setAsks((count) => count + 1);
      setChecked(Date.now());
    } catch (error) {
      report(error as Error);
    }
    setChecking(false);
  }
  // One program serves all accounts of a provider, and a sign-in decides the models.
  function ended(run: CliRun) {
    const provider = accounts.find(({ id }) => id === run.account)?.provider;
    for (const account of accounts)
      if (account.provider === provider) {
        forgetModels(account.id);
        if (account.enabled) void load(account.id);
      }
    checkAccounts().catch(report);
  }
  const cli = useCliRun(ended);
  // The failure of a command belongs to the account whose button was clicked.
  const [started, setStarted] = useState<string>();
  const setupOf = (account: ShownAccount): SetupProps => ({
    account,
    info: infos[account.id],
    run: cli.run?.account === account.id ? cli.run : undefined,
    busy: cli.run?.status === "running",
    failure: started === account.id ? cli.failure : undefined,
    start(command) {
      setStarted(account.id);
      void cli.start(account.id, command);
    },
    reply: cli.reply,
    stop: cli.stop,
  });
  const listed = accounts.filter(
    ({ id, provider }) => id !== provider || !isWaiting(accounts, provider) || kept.includes(id),
  );
  const current = listed.find(({ id }) => id === selected) ?? listed[0];
  function choose(id: string) {
    setFailure("");
    select(id);
  }
  async function change(id: string, patch: Partial<AccountInput>) {
    keep([...kept, id]);
    try {
      await changeAccount(id, patch);
      setFailure("");
    } catch (error) {
      report(error as Error);
      throw error;
    }
  }
  const canAdd = addable(accounts, policy).length > 0;
  return (
    <Group
      title={t("Providers")}
      action={
        <div className="provider-tools">
          <span role="status">{checking ? t("Checking…") : <LastChecked at={checked} />}</span>
          <Button
            size="icon-xs"
            variant="muted"
            data-tip
            aria-label={t("Refresh provider status")}
            disabled={checking}
            onClick={check}
          >
            <RefreshCw className={checking ? "spin" : ""} />
          </Button>
          {canAdd && (
            <Button id="pref-account-add" size="xs" variant="outline" onClick={() => add(true)}>
              <Plus />
              {t("Add provider")}
            </Button>
          )}
        </div>
      }
    >
      {failure && <p role="alert">{failure}</p>}
      <div className="provider-panel">
        <nav className="provider-list" aria-label={t("Providers")}>
          {listed.map((account) => (
            <ProviderListRow
              key={account.id}
              setup={setupOf(account)}
              selected={account === current}
              select={() => choose(account.id)}
            />
          ))}
        </nav>
        {current ? (
          <ProviderEditor
            key={current.id}
            controller={controller}
            setup={setupOf(current)}
            others={accounts.filter(({ id }) => id !== current.id)}
            change={(patch) => change(current.id, patch)}
          />
        ) : (
          <p className="provider-none">
            {t("No providers yet. Add one to start working with an agent.")}
          </p>
        )}
      </div>
      {adding && (
        <AddProvider accounts={accounts} added={choose} report={report} close={() => add(false)} />
      )}
    </Group>
  );
}
