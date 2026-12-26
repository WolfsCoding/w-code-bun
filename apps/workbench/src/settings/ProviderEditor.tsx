import { useState } from "react";
import { Download, EllipsisVertical, LoaderCircle } from "@w-code/icons";
import {
  accountName,
  accountProblem,
  firstAccount,
  isUntouched,
  type AccountInput,
} from "@w-code/agents/accounts";
import { providerInfo } from "@w-code/agents/providers";
import { allowsProvider, isLocked } from "@w-code/policy";
import { baseline, resolvePreferences } from "@w-code/preferences";
import { changeAccount, checkAccounts, type ShownAccount } from "../agents/accounts";
import { call } from "../app/api";
import { t } from "../i18n";
import { Held, ManagedBy } from "../policy/Managed";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { ColorPicker } from "../ui/ColorPicker";
import { CommandLine } from "../ui/CommandLine";
import { ConfirmDialog, type Confirmation, type MenuItem } from "../ui/dialogs";
import { MenuButton } from "../ui/MenuButton";
import { useSaveMark } from "../ui/SaveMark";
import { summary, versionLabel } from "./AccountStatus";
import { Switch } from "../ui/Switch";
import { Group, ModelInput, Row, TextInput, type ControlProps } from "./Controls";
import { CircleArrowUp } from "./icons";
import { commands, ProviderFields } from "./ProviderFields";
import { ProviderLogo } from "./ProviderLogo";
import { ProviderModels } from "./ProviderModels";
import { actionOf, hasSetup, ProviderSetup, type SetupProps } from "./ProviderSetup";
import { modelKeys } from "./Providers";
import { ProviderVariables } from "./ProviderVariables";

function removal({ provider, registry, home }: ShownAccount) {
  const kept = registry
    ? "Its saved secrets and the downloaded program are deleted. What it saved itself stays."
    : providerInfo[provider].custom
      ? "Its saved secrets are deleted. The program and what it saved itself stay."
      : home
        ? `Its saved secrets are deleted. The folder ${home} stays.`
        : "Its sign-in, saved secrets and the agent's own copies of its sessions are deleted.";
  return kept + " Its threads stay and need another account to go on.";
}

type Props = Pick<ControlProps, "controller"> & {
  setup: SetupProps;
  others: ShownAccount[];
  change: (patch: Partial<AccountInput>) => Promise<void>;
};
/** Everything about one account, after T3 Code's ProviderInstanceDetail. */
export function ProviderEditor({ controller, setup, others, change }: Props) {
  const { account, info, run, busy, start } = setup;
  const [asking, ask] = useState<Confirmation>();
  const look = useSaveMark();
  const { stored, write } = controller;
  const { policy } = stored;
  const prefs = resolvePreferences(stored, "device");
  const { id, provider } = account;
  const providerName = providerInfo[provider].name;
  const name = accountName(account);
  const first = id === provider;
  const allowed = allowsProvider(policy, provider);
  const key = first ? modelKeys[provider] : undefined;
  const locked = !!key && isLocked(policy, key);
  const base = baseline(policy);
  const { headline } = summary(account, info, policy);
  const on = account.enabled && allowed;
  const install = actionOf(info, "install");
  const update = actionOf(info, "update");
  const lastUpdate = update && run?.label === update.label ? run.status : undefined;
  const updating = lastUpdate === "running";
  const again = account.installed ? install : undefined;
  const removable = !first || !isUntouched(account);
  const menu: MenuItem[] = [];
  if (again)
    menu.push({
      label: t("Reinstall {name}", { name }),
      disabled: busy,
      action: () =>
        ask({
          title: t("Reinstall {name}?", { name }),
          description: t("This runs {command} from {source}.", {
            command: again.command,
            source: again.source,
          }),
          confirmLabel: t("Reinstall"),
          onConfirm: () => start(again.command),
        }),
    });
  if (!first)
    menu.push({
      label: t("Remove provider"),
      destructive: true,
      separatorBefore: !!again,
      action: () =>
        ask({
          title: t("Remove the {name} provider?", { name }),
          description: removal(account),
          confirmLabel: providerInfo[provider].custom ? "Remove agent" : "Remove account",
          destructive: true,
          onConfirm: async () => {
            await call("removeAccount", id);
            await checkAccounts();
          },
        }),
    });
  else if (removable)
    menu.push({
      label: t("Reset to defaults"),
      destructive: true,
      separatorBefore: !!again,
      action: () =>
        ask({
          title: t("Reset the {name} provider to its defaults?", { name }),
          description: t(
            "Its name, color, program, folder, arguments and variables go back to the default, and its saved secrets are deleted. No folder or sign-in is deleted.",
          ),
          confirmLabel: t("Reset"),
          destructive: true,
          onConfirm: () => {
            const { name, binary, args, env, home } = firstAccount(provider);
            return changeAccount(id, { name, binary, args, env, home, color: undefined });
          },
        }),
    });
  function check(patch: Partial<AccountInput>) {
    const problem = accountProblem({ ...account, ...patch }, others);
    return problem && problem.field in patch ? t(problem.message) : undefined;
  }
  return (
    <section className="provider-editor" aria-label={name}>
      <div className="provider-header">
        <ProviderLogo account={account} />
        <div>
          <h2 className="clip">{name}</h2>
          <p aria-live="polite">
            {updating ? t("Updating") : headline}
            {on && info?.version && " · " + versionLabel(info.version)}
          </p>
        </div>
        {menu.length > 0 && (
          <MenuButton
            size="icon-sm"
            variant="muted"
            data-tip={t("More actions")}
            aria-label={t("More actions for {name}", { name })}
            label={t("More actions for {name}", { name })}
            items={menu}
          >
            <EllipsisVertical />
          </MenuButton>
        )}
        {allowed && (
          <span className="pref-control">
            <Switch
              label={t("Enable {name}", { name })}
              checked={account.enabled}
              onChange={(enabled) => void change({ enabled }).catch(() => {})}
            />
          </span>
        )}
      </div>
      {on && !account.installed && info && !install && (
        <Alert
          tone="warning"
          title={t("Can't start {command}", { command: account.binary || commands[provider] })}
          action={
            <Button
              size="xs"
              variant="outline"
              onClick={() => document.querySelector<HTMLElement>("#pref-provider-binary input")?.focus()}
            >
              {t("Edit command")}
            </Button>
          }
        >
          <p>
            {account.binary && !providerInfo[provider].custom
              ? t("Change the command, or clear it to use {command}.", { command: commands[provider] })
              : t("Install {name}, or enter the full path to it.", { name })}
          </p>
        </Alert>
      )}
      {on && info?.version && info.latest && (
        <Alert
          icon={<CircleArrowUp />}
          title={t("Update available")}
          action={
            update && (
              <Button
                size="xs"
                variant="outline"
                data-tip={t("Runs {command}", { command: update.command })}
                disabled={busy}
                onClick={() => start(update.command)}
              >
                {updating ? <LoaderCircle className="spin" /> : <Download />}
                {updating ? t("Updating") : t("Update now")}
              </Button>
            )
          }
        >
          <p>{versionLabel(info.version) + " → " + versionLabel(info.latest)}</p>
          {update && lastUpdate === "failed" && <CommandLine command={update.command} />}
        </Alert>
      )}
      {allowed && hasSetup(setup) && (
        <Group title={t("Account")} hideTitle>
          <ProviderSetup {...setup} />
        </Group>
      )}
      {(allowed || key) && (
        <Group title={t("Launch settings")}>
          {allowed && <ProviderFields {...{ account, change, check }} />}
          {key && (
            <Row
              id={key}
              title={t("Default model")}
              description={
                <>
                  {t("For new threads. Leave it empty to use the current model or CLI default.")}
                  {policy && locked && <ManagedBy policy={policy} />}
                </>
              }
              reset={
                !locked && prefs[key] !== base[key]
                  ? () => write("device", { [key]: base[key] })
                  : undefined
              }
            >
              <Held when={locked || !allowed}>
                <ModelInput
                  title={providerName}
                  value={prefs[key]}
                  provider={key === "codexModel" ? "codex" : "claude"}
                  save={(model) => write("device", { [key]: model })}
                />
              </Held>
            </Row>
          )}
          {allowed && (
            <ProviderVariables
              saved={account.env}
              save={(env) => change({ env })}
              check={(env) => {
                const problem = accountProblem({ ...account, env }, others);
                return problem?.field === "value" ? problem : undefined;
              }}
            />
          )}
        </Group>
      )}
      {allowed && (
        <>
          <Group title={t("Appearance")}>
            <Row
              id="provider-name"
              title={t("Display name")}
              description={t("Shown in the model picker and in threads.")}
              mark={look.mark}
            >
              <ColorPicker
                label={t("Accent")}
                value={account.color}
                onChange={(color, settled) => settled && look.save(() => change({ color }))}
                onClear={() => look.save(() => change({ color: undefined }))}
              />
              <TextInput
                label={t("Display name")}
                value={account.name}
                placeholder={providerName}
                check={(name) => check({ name })}
                save={(name) => look.save(() => change({ name }))}
              />
            </Row>
          </Group>
          <ProviderModels
            {...{ account, prefs }}
            extendable={!!modelKeys[provider]}
            write={(patch) => write("device", patch)}
          />
        </>
      )}
      {asking && <ConfirmDialog dialog={asking} close={() => ask(undefined)} />}
    </section>
  );
}
