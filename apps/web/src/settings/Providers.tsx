import { accountName } from "@w-code/agents/accounts";
import { providerInfo, type Provider } from "@w-code/agents/providers";
import { useAccounts } from "../agents/accounts";
import { changes, Status } from "./AccountStatus";
import { Row } from "./Controls";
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
