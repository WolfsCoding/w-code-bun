import { accountName } from "@w-code/agents/accounts";
import { providerInfo, type Provider } from "@w-code/agents/providers";
import { allowsProvider, isLocked } from "@w-code/policy";
import { resolvePreferences } from "@w-code/preferences";
import { useAccounts } from "../agents/accounts";
import { Held, ManagedBy } from "../policy/Managed";
import { changes, Status } from "./AccountStatus";
import { ModelInput, Row, type ControlProps } from "./Controls";
import "./providers.css";

export const modelKeys: Partial<Record<Provider, "codexModel" | "claudeModel">> = {
  codex: "codexModel",
  claude: "claudeModel",
};

/** The state of every account. */
export function ProviderStates() {
  return useAccounts().map((account) => {
    const { id, provider } = account;
    const name = accountName(account);
    const details = changes(account);
    return (
      <div key={id} className="pref-provider">
        <img className="provider" alt="" src={"/" + provider + ".svg"} />
        <Row
          id={"account-" + id}
          title={name}
          description={
            <>
              {name !== providerInfo[provider].name && providerInfo[provider].name + " · "}
              <Status account={account} />
              {details && <span className="pref-changes">{details}</span>}
            </>
          }
        />
      </div>
    );
  });
}

/** Accounts belong to this computer. A project only chooses its default models. */
export function ProjectModels({ controller }: Pick<ControlProps, "controller">) {
  const { stored, write } = controller;
  const { policy } = stored;
  const prefs = resolvePreferences(stored, "project");
  return useAccounts().map((account) => {
    const { id, provider } = account;
    const key = id === provider ? modelKeys[provider] : undefined;
    if (!key) return null;
    const locked = isLocked(policy, key);
    return (
      <div key={id} className="pref-provider">
        <img className="provider" alt="" src={"/" + provider + ".svg"} />
        <Row
          id={key}
          title={accountName(account)}
          description={
            <>
              <Status account={account} />
              {policy && locked && <ManagedBy policy={policy} />}
            </>
          }
          reset={
            !locked && Object.hasOwn(stored.project, key)
              ? () => write("project", { [key]: null })
              : undefined
          }
        >
          <Held when={locked || !allowsProvider(policy, provider)}>
            <ModelInput
              title={providerInfo[provider].name}
              value={prefs[key]}
              provider={key === "codexModel" ? "codex" : "claude"}
              save={(model) => write("project", { [key]: model })}
            />
          </Held>
        </Row>
      </div>
    );
  });
}
