import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Blocks, Check, ExternalLink, LoaderCircle } from "@w-code/icons";
import {
  accountName,
  accountProblem,
  firstAccount,
  isUntouched,
  type AccountInput,
} from "@w-code/agents/accounts";
import { providerIds, providerInfo, type Provider } from "@w-code/agents/providers";
import type { RegistryAgent } from "@w-code/agents/registry";
import type { McpValue } from "@w-code/mcp";
import { allowsProvider, type Policy } from "@w-code/policy";
import { addAccount, changeAccount, checkAccounts, type ShownAccount } from "../agents/accounts";
import { call } from "../app/api";
import { t } from "../i18n";
import { usePolicy } from "../policy/Managed";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Radio } from "../ui/Checkbox";
import { ColorPicker } from "../ui/ColorPicker";
import { Fold } from "../ui/Fold";
import { TextField } from "../ui/TextField";
import { Wizard, WizardFooter, WizardHeader, WizardPanel, WizardSteps } from "../ui/Wizard";
import { Row } from "./Controls";
import { ProviderFields } from "./ProviderFields";
import { ProviderLogo } from "./ProviderLogo";
import { ProviderVariables } from "./ProviderVariables";
import { RegistryList } from "./RegistryList";

const offered: readonly Provider[] = [
  "codex",
  "claude",
  "grok",
  "opencode",
  "antigravity",
  "fx",
  "kiro",
];

/** Whether the first account of a provider that is off by default was never used. */
export const isWaiting = (accounts: readonly ShownAccount[], provider: Provider) =>
  !!providerInfo[provider].optional &&
  accounts.some((item) => item.id === provider && !item.enabled && isUntouched(item));
/** The providers one more account can be added of. A CLI without a folder variable has one. */
export const addable = (accounts: readonly ShownAccount[], policy: Policy | undefined) =>
  providerIds.filter((id) => {
    const { homeVariable, custom } = providerInfo[id];
    return allowsProvider(policy, id) && (homeVariable || custom || isWaiting(accounts, id));
  });
/** The name, numbered when an account has it already. */
function freeName(accounts: readonly ShownAccount[], name: string) {
  const taken = accounts
    .filter((item) => !isWaiting(accounts, item.provider) || item.id !== item.provider)
    .map((item) => accountName(item).toLowerCase());
  let free = name;
  for (let i = 2; taken.includes(free.toLowerCase()); i++) free = `${name} ${i}`;
  return free;
}

const noValues: McpValue[] = [];

type GridProps = {
  options: Provider[];
  free: Provider[];
  /** The ones with an account already. */
  added: Provider[];
  agents: RegistryAgent[];
  value: Provider | RegistryAgent | undefined;
  choose: (provider: Provider | RegistryAgent) => void;
};
const ProviderGrid = ({ options, agents, free, added, value, choose }: GridProps) => (
  <div className="provider-options" role="radiogroup" aria-label={t("Provider")}>
    {options.map((id) => (
      <label key={id}>
        <Radio
          name="provider"
          data-initial-focus={id === value || undefined}
          checked={id === value}
          disabled={!free.includes(id)}
          onChange={() => choose(id)}
        />
        <ProviderLogo account={{ provider: id, name: "" }} />
        <span className="clip">{providerInfo[id].name}</span>
        {added.includes(id) && <small>{t("Added")}</small>}
        {id === value && (
          <span className="provider-chosen" aria-hidden="true">
            <Check />
          </span>
        )}
      </label>
    ))}
    {agents.map((agent) => (
      <label key={"agent-" + agent.id}>
        <Radio
          name="provider"
          checked={typeof value === "object" && value.id === agent.id}
          disabled={agent.adding || agent.added}
          onChange={() => choose(agent)}
        />
        <span className="provider-logo">
          {agent.icon ? <img width={16} height={16} alt="" src={agent.icon} /> : <Blocks />}
        </span>
        <span className="clip">{agent.name}</span>
        {agent.added && <small>{t("Added")}</small>}
        {typeof value === "object" && value.id === agent.id && (
          <span className="provider-chosen" aria-hidden="true">
            <Check />
          </span>
        )}
      </label>
    ))}
  </div>
);

type Choice =
  | { kind: "provider"; provider: Provider }
  | { kind: "agent"; agent: RegistryAgent }
  /** A program that is already installed, or an agent of the registry by its ID. */
  | { kind: "command" | "agentId" };
const keyOf = (choice: Choice) =>
  choice.kind === "provider"
    ? choice.provider
    : choice.kind === "agent"
      ? "agent " + choice.agent.id
      : choice.kind;

type Props = {
  accounts: ShownAccount[];
  /** Called with the ID of the account that was added or turned on. */
  added: (account: string) => void;
  /** Shows a failure that came after the dialog was closed. */
  report: (error: Error) => void;
  close: () => void;
};
/** Adds a provider or one more account of it, after T3 Code's AddProviderInstanceDialog. */
export function AddProvider({ accounts, added, report, close }: Props) {
  const policy = usePolicy();
  const free = addable(accounts, policy);
  const options = offered.filter((id) => allowsProvider(policy, id));
  const present = options.filter(
    (id) => accounts.some(({ provider }) => provider === id) && !isWaiting(accounts, id),
  );
  const [agents, setAgents] = useState<RegistryAgent[]>([]);
  const featured = allowsProvider(policy, "acp")
    ? agents.filter((agent) =>
        /^(github-copilot(-cli)?|copilot|pi(-acp)?|muse(-code)?|cursor(-agent)?)$/.test(agent.id),
      )
    : [];
  const [selected, select] = useState<Provider | RegistryAgent | undefined>(
    () =>
      options.find((id) => free.includes(id) && !present.includes(id)) ??
      options.find((id) => free.includes(id)),
  );
  const [step, go] = useState(0);
  const selection: Choice | undefined =
    typeof selected === "string"
      ? { kind: "provider", provider: selected }
      : selected && featured.some((agent) => agent.id === selected.id && !agent.adding && !agent.added)
        ? { kind: "agent", agent: selected }
        : undefined;
  const [choice, setChoice] = useState<Choice>(selection ?? { kind: "provider", provider: "acp" });
  // What was entered for each choice, so that a look at another one loses nothing.
  const [drafts, setDrafts] = useState<Record<string, Partial<AccountInput>>>({});
  const [open, setOpen] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (!step) return;
    nameInput.current!.focus({ preventScroll: true });
    nameInput.current!.select();
  }, [step]);

  const key = keyOf(choice);
  const provider = choice.kind === "provider" ? choice.provider : "acp";
  const first = isWaiting(accounts, provider);
  const providerName = providerInfo[provider].name;
  const input: AccountInput = {
    ...firstAccount(provider),
    id: first ? provider : undefined,
    enabled: true,
    name:
      choice.kind === "provider"
        ? freeName(accounts, providerName)
        : choice.kind === "agent"
          ? freeName(accounts, choice.agent.name)
          : "",
    ...(choice.kind === "agent" && { registry: choice.agent.id }),
    ...drafts[key],
    ...(drafts[key]?.managedCodex && { binary: "", home: "" }),
  };
  const edit = (patch: Partial<AccountInput>) =>
    setDrafts((all) => ({ ...all, [key]: { ...all[key], ...patch } }));
  const problemOf = (account: AccountInput) =>
    accountProblem(
      account,
      accounts.filter(({ id }) => id !== account.id),
    );
  const found = problemOf(input);
  const problem =
    found && choice.kind === "agentId" && found.field === "binary"
      ? { ...found, message: "Enter the ID of an agent, such as devin." }
      : found;
  const folded =
    problem &&
    problem.field !== "name" &&
    (choice.kind === "provider" || problem.field === "requestedId" || problem.field === "value");
  const complaint = attempted && problem && problem.field !== "name" && (
    <p role="alert">{t(problem.message)}</p>
  );

  function details(next: Choice) {
    setChoice(next);
    setOpen(false);
    setAttempted(false);
    setFailure("");
    go(1);
  }
  function back() {
    setFailure("");
    go(0);
  }
  async function create() {
    if (choice.kind !== "agent" && choice.kind !== "agentId") {
      const account = first && input.name === providerName ? { ...input, name: "" } : input;
      if (!first) return addAccount(account);
      await changeAccount(provider, account);
      return provider;
    }
    const entries = await call("addRegistryAgent", input.registry!, input.requestedId);
    await checkAccounts();
    const { id } = entries.findLast(({ registry }) => registry === input.registry)!;
    // It is added by now. A name that cannot be saved is no reason to stay here.
    await changeAccount(id, { name: input.name, color: input.color, env: input.env }).catch(report);
    return id;
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!step) return selection && details(selection);
    if (problem) {
      setAttempted(true);
      if (folded) setOpen(true);
      if (problem.field === "name") nameInput.current!.focus();
      return;
    }
    setSaving(true);
    setFailure("");
    try {
      added(await create());
      if (live.current) close();
    } catch (error) {
      if (!live.current) return report(error as Error);
      setFailure((error as Error).message);
      setSaving(false);
    }
  }
  const title =
    choice.kind === "provider"
      ? providerName
      : choice.kind === "agent"
        ? choice.agent.name
        : choice.kind === "command"
          ? t("Local command")
          : t("Registry ID");
  return (
    <Wizard title={t("Add provider")} close={close}>
      <WizardHeader
        title={t("Add provider")}
        description={t("Add an account or configure a provider on {machine}.", { machine: t("Local") })}
      >
        <WizardSteps
          steps={[t("Provider"), t("Details")]}
          summaries={[title]}
          current={step}
          go={(to) => {
            if (to === step) return;
            if (!to) back();
            else if (selection) details(selection);
          }}
          disabled={saving}
        />
      </WizardHeader>
      {/* The problem goes while typing. Going with the next click, it would move what is clicked. */}
      <form onSubmit={submit} onChange={() => setAttempted(false)} noValidate>
        <WizardPanel>
          <div className="provider-choice" hidden={step !== 0}>
            {(options.length > 0 || featured.length > 0) && (
              <ProviderGrid
                agents={featured}
                {...{ options, free }}
                added={present}
                value={selected}
                choose={select}
              />
            )}
            {allowsProvider(policy, "acp") && (
              <RegistryList
                onAgents={setAgents}
                choose={(agent) => details({ kind: "agent", agent })}
                manual={(kind) => details({ kind })}
              />
            )}
          </div>
          <div key={key} className="provider-details" hidden={step !== 1}>
            {choice.kind === "agent" && (
              <div className="provider-agent">
                <div>
                  <strong className="clip">{choice.agent.name}</strong>
                  <p>{t("Version {version}", { version: choice.agent.version })}</p>
                </div>
                {choice.agent.about && (
                  <a
                    className="wc-button"
                    data-variant="outline"
                    data-size="sm"
                    href={choice.agent.about}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t("Docs")}
                    <ExternalLink />
                  </a>
                )}
              </div>
            )}
            <div className="pref-group">
              <Row
                id="provider-label"
                title={t("Name")}
                description={
                  attempted &&
                  problem?.field === "name" && <span role="alert">{t(problem.message)}</span>
                }
              >
                <TextField
                  ref={nameInput}
                  size="sm"
                  aria-label={t("Name")}
                  aria-invalid={attempted && problem?.field === "name"}
                  placeholder={t("e.g. {example}", { example: t("Work") })}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={60}
                  value={input.name}
                  onChange={(e) => edit({ name: e.target.value })}
                />
              </Row>
              {provider === "codex" && (
                <div className="provider-runtime" role="radiogroup" aria-label={t("How to run Codex")}>
                  {[false, true].map((managed) => (
                    <label key={String(managed)}>
                      <Radio
                        name="runtime"
                        checked={!!input.managedCodex === managed}
                        onChange={() => edit({ managedCodex: managed })}
                      />
                      <span>
                        <strong>{managed ? t("ChatGPT account") : t("Codex CLI")}</strong>
                        <p>
                          {managed
                            ? t(
                                "W Code installs its own copy of Codex and signs it in with your browser.",
                              )
                            : t("Uses the Codex CLI on Local and its sign-in.")}
                        </p>
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {choice.kind === "command" && <ProviderFields account={input} change={edit} />}
              {choice.kind === "agentId" && (
                <Row
                  id="provider-agent"
                  title={t("Agent ID")}
                  description={t("From the ACP Registry, such as devin.")}
                >
                  <TextField
                    size="sm"
                    aria-label={t("Agent ID")}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={100}
                    value={input.registry ?? ""}
                    onChange={(e) => edit({ registry: e.target.value.trim() || undefined })}
                  />
                </Row>
              )}
              {!folded && complaint}
              <Row
                id="provider-accent"
                title={t("Accent color")}
                description={t("Optional marker shown in the picker.")}
              >
                <ColorPicker
                  label={t("Accent")}
                  value={input.color}
                  onChange={(color) => edit({ color })}
                  onClear={() => edit({ color: undefined })}
                />
              </Row>
            </div>
            {(choice.kind === "agent" || choice.kind === "agentId") && (
              <p>
                {t(
                  "Others make this agent. Adding it downloads it and runs it with your permissions. It decides itself what it asks you about.",
                )}
              </p>
            )}
            {(!first || choice.kind === "provider") && (
              <Fold label={t("Advanced")} open={open} toggle={setOpen}>
                <div className="pref-group">
                  {!first && (
                    <Row
                      id="provider-instance"
                      title={t("Instance ID")}
                      description={t(
                        "How settings files refer to this provider. It can't be changed later.",
                      )}
                    >
                      <TextField
                        size="sm"
                        aria-label={t("Instance ID")}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={t("Automatic")}
                        value={input.requestedId ?? ""}
                        maxLength={40}
                        onChange={(event) =>
                          edit({ requestedId: event.target.value.trim() || undefined })
                        }
                      />
                    </Row>
                  )}
                  {choice.kind === "provider" && <ProviderFields account={input} change={edit} />}
                  <ProviderVariables
                    saved={noValues}
                    save={(env) => edit({ env })}
                    check={(env) => {
                      const found = problemOf({
                        ...input,
                        name: "-",
                        binary: input.managedCodex ? "" : "-",
                        args: [],
                        env,
                      });
                      return found?.field === "value" ? found : undefined;
                    }}
                  />
                  {folded && complaint}
                </div>
              </Fold>
            )}
          </div>
        </WizardPanel>
        {failure && (
          <div className="provider-failure">
            <Alert tone="error">{failure}</Alert>
          </div>
        )}
        <WizardFooter>
          <Button variant="ghost" disabled={saving} onClick={step ? back : close}>
            {step ? t("Back") : t("Cancel")}
          </Button>
          {(step > 0 || options.length > 0) && (
            <Button type="submit" disabled={saving || (!step && !selection)}>
              {saving && <LoaderCircle className="spin" />}
              {!step ? t("Next") : saving ? t("Adding…") : t("Add provider")}
            </Button>
          )}
        </WizardFooter>
      </form>
    </Wizard>
  );
}
