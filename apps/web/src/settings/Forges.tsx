import { Checkbox } from "../ui/Checkbox";
import { useEffect, useState } from "react";
import type { Project } from "@w-code/contracts";
import { hostOf, services, trackers, type ForgeAccount, type ServiceId } from "@w-code/forges/services";
import { sameScope, type IssueSource } from "@w-code/issues/types";
import { resolvePreferences } from "@w-code/preferences";
import { t } from "../i18n";
import { call } from "../app/api";
import { ConfirmDialog } from "../ui/dialogs";
import { TextField } from "../ui/TextField";
import { Masked } from "./GithubAccounts";
import type { SettingsController } from "./preferences";

type Props = {
  service: ServiceId;
  accounts: ForgeAccount[];
  update: (accounts: ForgeAccount[]) => void;
  projects: Project[];
  controller: SettingsController;
};
function Bindings({
  account,
  projects,
  controller,
}: { account: ForgeAccount } & Pick<Props, "projects" | "controller">) {
  const [sources, loaded] = useState<IssueSource[]>();
  const [failure, fail] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    call("trackerSources", account.id).then(
      (result) => active && loaded(result),
      (error) => active && fail(error.message),
    );
    return () => {
      active = false;
    };
  }, [account.id, attempt]);
  const name = services[account.service].name;
  const noun = account.service === "linear" ? "team" : "project";
  const { issueBindings } = resolvePreferences(controller.stored, "device");
  if (failure)
    return (
      <div role="alert">
        {failure}{" "}
        <button
          type="button"
          className="pref-action"
          onClick={() => {
            fail("");
            retry(attempt + 1);
          }}
        >
          {t("Retry")}
        </button>
      </div>
    );
  if (!sources) return <p>{t("Loading…")}</p>;
  return (
    <>
      <strong>{t("Projects")}</strong>
      <p>
        Pick one or more {name} {noun}s for each project. Their issues list beside the repository's own,
        and agents file new issues in the first one unless asked for another.
      </p>
      {projects.map(({ name: project, id }) => {
        const linked = issueBindings[id] ?? [];
        const selected = sources.filter((src) => linked.some((item) => sameScope(src, item)));
        return (
          <div key={id} className="sc-line">
            <span>{project}</span>
            <details className="sc-bind">
              <summary aria-label={name + " " + noun + " for " + project}>
                {selected.map((src) => src.name).join(", ") || t("Not bound")}
              </summary>
              {!sources.length && <p>No {noun}s available.</p>}
              {sources.map((src) => (
                <label key={src.repository}>
                  <Checkbox
                    checked={selected.includes(src)}
                    onChange={(event) => {
                      const list = event.target.checked
                        ? [
                            ...linked,
                            {
                              host: hostOf(account.site),
                              repository: src.repository,
                              ...(src.account && { account: src.account }),
                            },
                          ]
                        : linked.filter((item) => !sameScope(src, item));
                      controller.write("device", { issueBindings: { ...issueBindings, [id]: list } });
                    }}
                  />
                  {src.name}
                </label>
              ))}
            </details>
          </div>
        );
      })}
    </>
  );
}
export function ForgeDetails({ service, accounts, update, projects, controller }: Props) {
  const { name, site, address: field, email: needsEmail, token: secret, hostLabels } = services[service];
  const tracker = trackers.includes(service);
  const [adding, add] = useState(false);
  const [address, setAddress] = useState(site ?? "");
  const [sshHost, setSshHost] = useState("");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [access, setAccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState("");
  const [leaving, leave] = useState<ForgeAccount>();
  async function save(work: Promise<ForgeAccount[]>) {
    setBusy(true);
    fail("");
    try {
      const next = await work;
      update(next);
      setToken("");
      setAccess("");
      setEmail("");
      setAddress(site ?? "");
      setSshHost("");
      add(false);
      if (leaving && tracker) {
        const { issueBindings } = resolvePreferences(controller.stored, "device");
        controller.write("device", {
          issueBindings: Object.fromEntries(
            Object.entries(issueBindings).map(([id, list]) => [
              id,
              list.filter(
                (binding) =>
                  binding.host !== hostOf(leaving.site) || binding.account !== leaving.trackerAccount,
              ),
            ]),
          ),
        });
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const common = { autoComplete: "off", spellCheck: false };
  const valid =
    !!access.trim() ||
    (!!token.trim() && (!field || !!address.trim()) && (!needsEmail || !!email.trim()));
  return (
    <fieldset className="sc-form" disabled={busy}>
      {accounts.map((account) => (
        <div key={account.id} className="sc-host">
          <div className="sc-line">
            <span>
              <Masked value={account.login} /> · {hostOf(account.site)}
            </span>
            {account.source ? (
              <code>{account.source}</code>
            ) : (
              <button
                className="pref-action"
                type="button"
                aria-label={(tracker ? "Disconnect " : "Remove ") + name}
                onClick={() => leave(account)}
              >
                {t(tracker ? "Disconnect" : "Remove")}
              </button>
            )}
          </div>
          {tracker && <Bindings {...{ account, projects, controller }} />}
        </div>
      ))}
      {!!accounts.length && tracker && !adding ? (
        <div className="sc-line">
          <span>
            {t("Another account")}
            <p>Connect a second {name} workspace or user.</p>
          </span>
          <button type="button" className="pref-action" onClick={() => add(true)}>
            + {t("Add account")}
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (valid)
              void save(
                call("signInForge", {
                  service,
                  token: access.trim() || token,
                  ...(access.trim() && { accessToken: true }),
                  ...(field && { address }),
                  ...(sshHost && { sshHost }),
                  ...(needsEmail && !access.trim() && { email }),
                }),
              );
          }}
        >
          {service === "bitbucket" && (
            <label>
              Access token
              <TextField
                type="password"
                autoComplete="new-password"
                value={access}
                onChange={(e) => setAccess(e.target.value)}
              />
              <small>
                A repository, project or workspace access token takes precedence over the API token.
              </small>
            </label>
          )}
          {field && (
            <label>
              {t(field.label)}
              <TextField
                {...common}
                inputMode="url"
                placeholder={field.placeholder}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </label>
          )}
          {hostLabels && address.trim().replace(/\/+$/, "") !== site && (
            <label>
              SSH host, if it differs
              <TextField
                {...common}
                placeholder="ssh.example.com"
                value={sshHost}
                onChange={(e) => setSshHost(e.target.value)}
              />
            </label>
          )}
          {needsEmail && (
            <label>
              {service === "bitbucket" ? "Atlassian email" : t("Email")}
              <TextField
                {...common}
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
          )}
          <label>
            {t(secret.label)}
            <TextField
              aria-label={secret.label}
              type="password"
              autoComplete="new-password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
          <div className="sc-line">
            <p>
              {tracker ? t("Stored on the server.") : t(secret.hint)}{" "}
              {secret.page && (
                <a href={secret.page} target="_blank" rel="noopener noreferrer">
                  {t(service === "bitbucket" ? "Create an API token" : "Create one")} ↗
                </a>
              )}
            </p>
            {adding && (
              <button
                type="button"
                className="pref-action"
                onClick={() => {
                  add(false);
                  setToken("");
                }}
              >
                {t("Cancel")}
              </button>
            )}
            <button type="submit" className="pref-action" disabled={!valid}>
              {t(tracker ? "Connect" : "Save")}
            </button>
          </div>
        </form>
      )}
      {failure && <p role="alert">{failure}</p>}
      {leaving && (
        <ConfirmDialog
          dialog={{
            title: t("Sign out of {name}?", { name: hostOf(leaving.site) }),
            description: t(
              "The saved token is deleted from this computer. It keeps working elsewhere until you revoke it there.",
            ),
            confirmLabel: t("Sign out"),
            destructive: true,
            onConfirm: () => save(call("signOutForge", leaving.id)),
          }}
          close={() => leave(undefined)}
        />
      )}
    </fieldset>
  );
}
