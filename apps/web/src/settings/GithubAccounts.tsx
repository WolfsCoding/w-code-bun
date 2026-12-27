import type { Project } from "@w-code/contracts";
import { useRemotes } from "../projects/useRemotes";
import { useState, useEffect } from "react";
import type { GitHubHost } from "@w-code/github/accounts";
import { call } from "../app/api";
import { t } from "../i18n";
import { Switch } from "../ui/Switch";
import { TextField } from "../ui/TextField";
import { Choice, Row } from "./Controls";

export function Masked({ value }: { value: string }) {
  const [visible, show] = useState(false);
  return (
    <button
      type="button"
      className="sc-mask-value"
      data-tip={t(visible ? "Click to hide account" : "Click to reveal account")}
      aria-label={t("Toggle source control account visibility")}
      aria-pressed={visible}
      onClick={() => show(!visible)}
    >
      {visible ? value : "••••••••"}
    </button>
  );
}

function Host({ item, save }: { item: GitHubHost; save: (work: Promise<GitHubHost[]>) => void }) {
  const { host, accounts, active, chosen, overrides = {}, saved, disabled } = item;
  const [reveal, show] = useState(false);
  const [adding, add] = useState(false);
  const [name, type] = useState("");
  const choices = Object.fromEntries(
    accounts.map((login, i) => [login, reveal ? login : "Account " + (i + 1)]),
  );
  const available = accounts.length > 1 || !!chosen || Object.keys(overrides).length > 0;
  return (
    <div className="sc-host">
      <div className="sc-line">
        <strong>{host}</strong>
        {available && (
          <button type="button" className="pref-action" onClick={() => show(!reveal)}>
            {t(reveal ? "Hide GitHub accounts" : "Reveal GitHub accounts")}
          </button>
        )}
        {saved && (
          <button
            className="pref-action"
            type="button"
            aria-label={"Remove GitHub token for " + host}
            onClick={() => save(call("githubToken", host, null))}
          >
            {t("Remove")}
          </button>
        )}
        <Switch
          label={"Use GitHub on " + host}
          checked={!disabled}
          onChange={(enabled) => save(call("configureGithub", host, enabled))}
        />
      </div>
      {saved ? (
        <p>
          {item.app ? "GitHub App" : "Saved token"} · <Masked value={saved} />
        </p>
      ) : available ? (
        <>
          <div className="sc-line">
            <span>{t("Default account")}</span>
            <Choice
              title={"GitHub account for " + host}
              value={chosen ?? ""}
              options={{
                "": t("Use active login") + (active ? " (" + choices[active] + ")" : ""),
                ...choices,
                ...(chosen && !accounts.includes(chosen) ? { [chosen]: t("Signed out") } : {}),
              }}
              select={(login) => save(call("useGithubAccount", host, login || null))}
            />
          </div>
          {Object.entries(overrides).map(([repo, login]) => (
            <div key={repo} className="sc-line">
              <span>{repo}</span>
              <Choice
                title={"GitHub account for " + repo + " on " + host}
                value={login}
                options={choices}
                select={(next) => save(call("configureGithub", host, !disabled, repo, next))}
              />
              <button
                className="pref-action"
                type="button"
                aria-label={"Remove override for " + repo}
                onClick={() => save(call("configureGithub", host, !disabled, repo))}
              >
                {t("Remove")}
              </button>
            </div>
          ))}
          {adding ? (
            <div className="sc-line">
              <TextField
                autoFocus
                aria-label="Owner or repository"
                placeholder="owner or owner/repository"
                value={name}
                onChange={(e) => type(e.target.value)}
              />
              <Choice
                title="Override account"
                options={{ "": "Choose account", ...choices }}
                value=""
                disabled={!name.trim()}
                select={(login) => {
                  if (login) {
                    save(call("configureGithub", host, !disabled, name.trim(), login));
                    add(false);
                    type("");
                  }
                }}
              />
              <button type="button" onClick={() => add(false)}>
                {t("Cancel")}
              </button>
            </div>
          ) : (
            <button className="pref-action" type="button" onClick={() => add(true)}>
              {t("Add override")}
            </button>
          )}
        </>
      ) : active ? (
        <p>
          Signed in as <Masked value={active} />
        </p>
      ) : null}
    </div>
  );
}
function AppSignIn({ changed }: { changed: () => void }) {
  const [pending, start] = useState<{ id: string; code: string; interval: number }>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  useEffect(() => {
    if (!pending) return;
    let current = true;
    let timer = window.setTimeout(poll, pending.interval);
    function poll() {
      if (!pending) return;
      call("pollGithubSignIn", pending.id).then(
        (interval) => {
          if (!current) return;
          if (interval) timer = window.setTimeout(poll, interval);
          else {
            start(undefined);
            changed();
          }
        },
        (e) => {
          if (current) {
            start(undefined);
            fail(String(e));
          }
        },
      );
    }
    return () => {
      current = false;
      window.clearTimeout(timer);
      void call("cancelGithubSignIn", pending.id).catch(() => {});
    };
  }, [pending]);
  return (
    <>
      {pending ? (
        <div className="sc-line">
          <a href="https://github.com/login/device" target="_blank" rel="noopener noreferrer">
            {t("Open GitHub and enter this code")} ↗
          </a>
          <code>{pending.code}</code>
          <button className="pref-action" type="button" onClick={() => start(undefined)}>
            {t("Cancel")}
          </button>
        </div>
      ) : (
        <button
          className="pref-action"
          type="button"
          disabled={busy}
          onClick={() => {
            wait(true);
            fail("");
            call("startGithubSignIn")
              .then(start, (e) => fail(String(e)))
              .finally(() => wait(false));
          }}
        >
          {t("Sign in with GitHub")}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function GithubAccounts({
  app,
  hosts,
  changed,
}: {
  app?: boolean;
  hosts: GitHubHost[];
  changed: () => void;
}) {
  const [address, setAddress] = useState("github.com");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const host = address
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, "")
    .replace(/\/$/, "");
  const safe = /^[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?$/.test(host);
  async function save(work: Promise<GitHubHost[]>) {
    setBusy(true);
    setError("");
    try {
      await work;
      setToken("");
      changed();
      window.dispatchEvent(new Event("github-accounts-changed"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="sc-form">
      {app && !hosts.some((h) => h.host === "github.com" && h.saved) && <AppSignIn changed={changed} />}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (safe && token.trim()) void save(call("githubToken", host, token.trim()));
        }}
      >
        <p>
          A token saved here is used before <code>GH_TOKEN</code> and the <code>gh</code> login. Give it
          read and write access to pull requests and contents.{" "}
          {safe && (
            <a
              href={"https://" + host + "/settings/personal-access-tokens/new"}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("Create a token")} ↗
            </a>
          )}
        </p>
        <div className="sc-inputs">
          <label>
            {t("Host")}
            <TextField
              autoComplete="off"
              spellCheck={false}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </label>
          <label>
            {t("Token")}
            <TextField
              aria-label="GitHub token"
              type="password"
              autoComplete="new-password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
        </div>
        <div className="sc-line">
          <p>
            {hosts.some((h) => h.saved)
              ? "Saved for " +
                hosts
                  .filter((h) => h.saved)
                  .map((h) => h.host)
                  .join(", ") +
                "."
              : "No token saved; the server uses GH_TOKEN or the gh login."}
          </p>
          <button type="submit" className="pref-action" disabled={!safe || !token.trim()}>
            {t("Save")}
          </button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
      {hosts.map((item) => (
        <Host key={item.host} {...{ item, save }} />
      ))}
    </fieldset>
  );
}

export function ProjectGithubAccount({ projects }: { projects: readonly Project[] }) {
  const remotes = useRemotes(projects);
  const addresses = [...new Set(projects.map((p) => remotes[p.id]?.address).filter(Boolean))];
  const [hosts, setHosts] = useState<GitHubHost[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reveal, show] = useState(false);
  useEffect(() => {
    let current = true;
    const refresh = () =>
      call("githubHosts").then(
        (list) => {
          if (current) setHosts(list);
        },
        () => {},
      );
    window.addEventListener("github-accounts-changed", refresh);
    void refresh();
    return () => {
      current = false;
      window.removeEventListener("github-accounts-changed", refresh);
    };
  }, []);
  if (addresses.length !== 1) return null;
  const [host, owner, repo, ...extra] = addresses[0].split("/");
  const item = hosts.find((h) => h.host === host);
  if (!repo || extra.length || !item || item.disabled || item.saved || item.accounts.length < 2)
    return null;
  const name = owner + "/" + repo;
  const choices = Object.fromEntries(
    item.accounts.map((login, i) => [login, reveal ? login : "Account " + (i + 1)]),
  );
  return (
    <Row
      id="projectGithub"
      title={t("GitHub account")}
      description={t("Choose which GitHub account to use for {repository}.", { repository: name })}
      below={error ? <p role="alert">{error}</p> : undefined}
    >
      <button className="pref-action" onClick={() => show(!reveal)}>
        {t(reveal ? "Hide GitHub accounts" : "Reveal GitHub accounts")}
      </button>
      <Choice
        title={t("GitHub account")}
        disabled={busy}
        options={{ "": t("Use default"), ...choices }}
        value={item.overrides?.[name] ?? ""}
        select={(login) => {
          setBusy(true);
          setError("");
          call("configureGithub", host, true, name, login || undefined)
            .then(
              (list) => {
                setHosts(list);
                window.dispatchEvent(new Event("github-accounts-changed"));
              },
              (e) => setError(String(e)),
            )
            .finally(() => setBusy(false));
        }}
      />
    </Row>
  );
}
