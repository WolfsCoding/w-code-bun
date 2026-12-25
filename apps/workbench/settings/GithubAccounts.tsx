import { useState } from "react";
import type { GitHubHost } from "../../../packages/github/accounts";
import { call } from "../app/api";
import { t } from "../i18n";
import { Choice, Row } from "./Controls";

const gone = ({ accounts, chosen }: GitHubHost) => !!chosen && !accounts.includes(chosen);

/** Picks which of the accounts gh is signed in with is used on one server. */
export function GithubAccount({ item, changed }: { item?: GitHubHost; changed: () => void }) {
  const [failure, setFailure] = useState("");
  if (!item || (item.accounts.length < 2 && !gone(item))) return null;
  const { host, accounts, active, chosen } = item;
  return (
    <>
      <Choice
        title={t("Account for {host}", { host })}
        value={chosen ?? ""}
        options={{
          "": active ? t("Same as gh ({account})", { account: active }) : t("Same as gh"),
          ...Object.fromEntries(accounts.map((login) => [login, login])),
          ...(chosen && gone(item) && { [chosen]: t("{account} (signed out)", { account: chosen }) }),
        }}
        select={(login) => {
          setFailure("");
          call("useGithubAccount", host, login || null)
            .then(changed)
            .catch((error: Error) => setFailure(error.message));
        }}
      />
      {failure && <p role="alert">{failure}</p>}
    </>
  );
}

/** The GitHub Enterprise servers that gh is signed in to. */
export function EnterpriseHosts({ hosts, changed }: { hosts: GitHubHost[]; changed: () => void }) {
  return hosts.map((item) => (
    <Row
      key={item.host}
      id={"github-" + item.host}
      title={item.host}
      description={
        gone(item) ? (
          t("GitHub Enterprise · gh is no longer signed in as {account}.", { account: item.chosen! })
        ) : (
          <span className="pref-found">
            {t("GitHub Enterprise · signed in as {account}", {
              account: item.chosen ?? item.active ?? item.accounts[0],
            })}
          </span>
        )
      }
    >
      <GithubAccount item={item} changed={changed} />
    </Row>
  ));
}
