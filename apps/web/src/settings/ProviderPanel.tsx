import { useEffect, useRef, useState } from "react";
import { Plus, RefreshCw } from "@w-code/icons";
import { accountName, type AccountInput } from "@w-code/agents/accounts";
import type { CliRun } from "@w-code/agents/clis";
import { runtime } from "../app/api";
import {
  changeAccount,
  checkAccounts,
  refreshAccounts,
  useAccounts,
  type ShownAccount,
} from "../agents/accounts";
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
  const enabled = setup.project?.enabled ?? account.enabled;
  const { headline, tone } = summary({ ...account, enabled }, info, policy);
  const updating = run?.status === "running" && run.label === actionOf(info, "update")?.label;
  return (
    <button
      ref={
        selected
          ? (row) => {
              const list = row?.parentElement;
              if (!row || !list) return;
              const bounds = list.getBoundingClientRect();
              const { left, right, top, bottom } = row.getBoundingClientRect();
              if (left < bounds.left || right > bounds.right) list.scrollLeft += left - bounds.left - 24;
              if (top < bounds.top || bottom > bounds.bottom) list.scrollTop += top - bounds.top - 24;
            }
          : undefined
      }
      id={"pref-account-" + account.id}
      aria-current={selected || undefined}
      data-on={enabled}
      onClick={select}
    >
      <ProviderLogo account={account} />
      <span>
        <span>
          <strong dir="auto" className="clip">
            {accountName(account)}
          </strong>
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
          <span className="clip">
            {updating ? t("Updating") : enabled && info?.signedIn && info.plan ? info.plan : headline}
          </span>
        </span>
      </span>
    </button>
  );
}

function LastChecked({ at }: { at: number }) {
  const [now, setNow] = useState(Date.now);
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

type Props = ControlProps & {
  /** The setting a search result asked for. */
  target?: string;
};
/** The accounts of every provider next to the settings of one, after T3 Code's ProviderSettingsPanel. */
export function ProviderPanel({ controller, target, scope }: Props) {
  const accounts = useAccounts();
  const policy = usePolicy();
  const { infos, load, checked } = useCliInfos(accounts);
  const [selected, select] = useState(() => wanted(target));
  useEffect(() => {
    const id = wanted(target);
    if (!id) return;
    select(id);
    keep((previous) => (previous.includes(id) ? previous : [...previous, id]));
  }, [target]);
  // One that was just turned off stays in the list until the page is opened again.
  const [kept, keep] = useState(() => [selected]);
  const [adding, add] = useState(false);
  const [failure, setFailure] = useState("");
  const [checking, setChecking] = useState(false);
  const [batch, setBatch] = useState(false);
  const cancel = useRef(false);
  useEffect(
    () => () => {
      cancel.current = true;
    },
    [],
  );
  const report = (error: Error) => setFailure(error.message);
  async function check() {
    setFailure("");
    setChecking(true);
    try {
      await runtime.runPromise(refreshAccounts("manual"));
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
  function projectFor(account: ShownAccount): SetupProps["project"] {
    if (scope !== "project") return;
    const overrides = controller.members.map(
      (id) => controller.storedOf(id).project.providerOverrides ?? {},
    );
    const values = overrides.map((row) => row[account.id] ?? account.enabled);
    return {
      enabled: values[0] ?? account.enabled,
      overridden: overrides.some((row) => Object.hasOwn(row, account.id)),
      mixed: values.some((value) => value !== values[0]),
      set(value) {
        controller.members.forEach((id, index) => {
          const next = { ...overrides[index] };
          if (value === undefined) delete next[account.id];
          else next[account.id] = value;
          controller.write("project", { providerOverrides: Object.keys(next).length ? next : null }, [
            id,
          ]);
        });
      },
    };
  }
  const setupOf = (account: ShownAccount): SetupProps => ({
    account,
    project: projectFor(account),
    info: infos[account.id],
    run: cli.run?.account === account.id ? cli.run : undefined,
    busy: batch || cli.run?.status === "running",
    failure: started === account.id ? cli.failure : undefined,
    start(command) {
      setStarted(account.id);
      void cli.start(account.id, command);
    },
    reply: cli.reply,
    stop() {
      cancel.current = true;
      cli.stop();
    },
  });
  const listed = accounts.filter(
    (item) =>
      item.id !== item.provider ||
      !isWaiting(accounts, item.provider) ||
      kept.includes(item.id) ||
      projectFor(item)?.overridden,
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
  const updates = new Map<string, ShownAccount>();
  for (const item of listed) {
    const info = infos[item.id];
    const action = actionOf(info, "update");
    if (item.enabled && info?.latest && action && !updates.has(action.command))
      updates.set(action.command, item);
  }
  async function updateAll() {
    if (batch || cli.run?.status === "running") return;
    setBatch(true);
    cancel.current = false;
    setFailure("");
    const failed: string[] = [];
    try {
      for (const [command, account] of updates) {
        if (cancel.current) break;
        setStarted(account.id);
        const result = await cli.start(account.id, command);
        if (result?.status !== "done") failed.push(accountName(account));
      }
      if (failed.length && !cancel.current)
        setFailure(t("Could not update {names}", { names: failed.join(", ") }));
    } finally {
      setBatch(false);
    }
  }
  const canAdd = addable(accounts, policy).length > 0;
  return (
    <Group
      title={t("Providers")}
      action={
        <div className="provider-tools">
          <span role="status">
            {checking || (!checked && accounts.some((account) => account.enabled)) ? (
              t("Checking…")
            ) : checked ? (
              <LastChecked at={checked} />
            ) : null}
          </span>
          <Button
            size="icon-xs"
            variant="muted"
            data-tip
            aria-label={t("Refresh provider status")}
            aria-busy={checking}
            disabled={checking || batch}
            onClick={check}
          >
            <RefreshCw className={checking ? "spin" : ""} />
          </Button>
          {(batch || updates.size > 0) && (
            <Button
              size="xs"
              variant="muted"
              disabled={batch || checking || cli.run?.status === "running"}
              data-tip={[...updates.values()].map(accountName).join(", ")}
              onClick={updateAll}
            >
              {batch ? t("Updating…") : t("Update all")}
            </Button>
          )}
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
