import { useState } from "react";
import { Undo2, Download, EllipsisVertical, LoaderCircle } from "@w-code/icons";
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
import { Inheritance } from "./Inheritance";
import { Redacted } from "../ui/Redacted";
import { summary, versionLabel } from "./AccountStatus";
import { Switch } from "../ui/Switch";
import { Group, ModelInput, Row, TextInput, type ControlProps } from "./Controls";
import { CircleArrowUp } from "./icons";
import { commands, ProviderFields } from "./ProviderFields";
import { ProviderKey, signInVariable } from "./ProviderKey";
import { ProviderLogo } from "./ProviderLogo";
import { NativeSessions } from "./NativeSessions";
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
  const { account, info, run, busy, start, project } = setup;
  const usage = useSaveMark();
  const variable = signInVariable(account);
  const keyValues = account.env.filter((item) => item.name === variable);
  const readsUsage = ["codex", "claude", "antigravity"].includes(account.provider);
  const [asking, ask] = useState<Confirmation>();
  const look = useSaveMark();
  const { stored, write } = controller;
  const { policy } = stored;
  const prefs = resolvePreferences(stored, "device");
  const modelScope = project ? "project" : "device";
  const modelPrefs = resolvePreferences(stored, modelScope);
  const { id, provider } = account;
  const providerName = providerInfo[provider].name;
  const name = accountName(account);
  const first = id === provider;
  const allowed = allowsProvider(policy, provider);
  const key = first ? modelKeys[provider] : undefined;
  const locked = !!key && isLocked(policy, key);
  const base = baseline(policy);
  const enabled = project?.enabled ?? account.enabled;
  const { headline } = summary({ ...account, enabled }, info, policy);
  const on = account.enabled && allowed;
  const install = actionOf(info, "install");
  const update = actionOf(info, "update");
  const lastUpdate = update && run?.label === update.label ? run.status : undefined;
  const updating = lastUpdate === "running";
  const again = account.installed ? actionOf(info, "reinstall") : undefined;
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
            return changeAccount(id, {
              name,
              binary,
              args,
              env,
              home,
              usageAccess: undefined,
              color: undefined,
            });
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
          <h2 dir="auto" className="clip">
            {name}
            {provider === "kiro" && <small className="provider-badge">{t("Early Access")}</small>}
          </h2>
          <p aria-live="polite">
            {updating ? t("Updating") : headline}
            {on && info?.plan && " · " + info.plan}
            {on && info?.user && (
              <>
                {" "}
                · <Redacted label={t("Toggle account email visibility")} text={info.user} />
              </>
            )}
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
            {project?.overridden && (
              <>
                <Inheritance
                  title={name}
                  mixed={project.mixed}
                  sources={controller.members.map((id) => {
                    const value = controller.storedOf(id).project.providerOverrides?.[account.id];
                    return {
                      id,
                      place: controller.members.length > 1 ? id : undefined,
                      layers: {
                        project: { value: value === undefined ? undefined : value ? t("On") : t("Off") },
                        environment: account.enabled ? t("On") : t("Off"),
                        builtIn: firstAccount(provider).enabled ? t("On") : t("Off"),
                      },
                    };
                  })}
                />
                <Button
                  size="icon-xs"
                  variant="muted"
                  aria-label={t("Reset {name} enablement to default", { name })}
                  data-tip={t("Reset to the device setting")}
                  onClick={() => project.set()}
                >
                  <Undo2 />
                </Button>
              </>
            )}
            {project?.mixed && <small>{t("Mixed")}</small>}
            <Switch
              label={t("Enable {name}", { name })}
              checked={enabled && !project?.mixed}
              mixed={project?.mixed}
              disabled={!!project && isLocked(policy, "providerOverrides")}
              onChange={(enabled) =>
                project ? project.set(enabled) : void change({ enabled }).catch(() => {})
              }
            />
          </span>
        )}
      </div>
      {project && (
        <p className="provider-scope">
          {key
            ? t(
                "The switch and default model apply to this project. Other settings apply to the whole environment.",
              )
            : t("The switch applies to this project. Other settings apply to the whole environment.")}
        </p>
      )}
      {project && allowed && !account.enabled && (
        <Alert
          action={
            <Button
              variant="outline"
              size="xs"
              onClick={() => void change({ enabled: true }).catch(() => {})}
            >
              {t("Turn on")}
            </Button>
          }
        >
          {t("{name} is off for this environment. Turn it on there to install it or sign in.", { name })}
        </Alert>
      )}
      {on && !account.installed && info && !install && account.managedCodex && (
        <Alert tone="warning">
          {t(
            "Could not find a Codex release. Check your connection and refresh provider status to try again.",
          )}
        </Alert>
      )}
      {on && !account.installed && info && !install && !account.managedCodex && (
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
      {allowed && (hasSetup(setup) || readsUsage || variable) && (
        <Group title={t("Account")} hideTitle>
          {hasSetup(setup) && <ProviderSetup {...setup} usingKey={!!keyValues.length} />}
          {variable && <ProviderKey {...{ account, change, variable }} />}
          {readsUsage && (
            <Row
              id="provider-usage"
              title={t("Show in Usage")}
              mark={usage.mark}
              description={t("Read this account’s subscription limits and reset times for Usage.")}
            >
              <Switch
                label={t("Show {name} in Usage", { name })}
                checked={account.usageAccess !== false}
                onChange={(usageAccess) => usage.save(() => change({ usageAccess }))}
              />
            </Row>
          )}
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
                !locked && (project ? Object.hasOwn(stored.project, key) : prefs[key] !== base[key])
                  ? () => write(modelScope, { [key]: project ? null : base[key] })
                  : undefined
              }
            >
              <Held when={locked || !allowed}>
                <ModelInput
                  title={providerName}
                  value={modelPrefs[key]}
                  provider={key === "codexModel" ? "codex" : "claude"}
                  save={(model) => write(modelScope, { [key]: model })}
                />
              </Held>
            </Row>
          )}
          {allowed && (
            <ProviderVariables
              saved={account.env.filter((item) => item.name !== variable)}
              save={(env) => change({ env: [...env, ...keyValues] })}
              check={(env) => {
                const index = env.findIndex((value) => value.name === variable);
                if (index >= 0)
                  return { field: "value", index, message: "Use the account key field above." };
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
          {account.registry && account.ready && (
            <NativeSessions account={id} preferred={project ? controller.members[0] : undefined} />
          )}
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
