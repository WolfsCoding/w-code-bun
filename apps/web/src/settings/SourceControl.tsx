import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, RefreshCw } from "@w-code/icons";
import type { Project, SourceControlStatus } from "@w-code/contracts";
import type { GitHubHost } from "@w-code/github/accounts";
import { codeHosts, services, type ForgeAccount } from "@w-code/forges/services";
import { resolvePreferences } from "@w-code/preferences";
import { isDecided } from "@w-code/policy";
import { call } from "../app/api";
import { t } from "../i18n";
import { Switch } from "../ui/Switch";
import { Group, Row } from "./Controls";
import { GitIcon, JujutsuIcon } from "./VcsIcons";
import { ForgeDetails } from "./Forges";
import { GithubAccounts, Masked } from "./GithubAccounts";
import type { SettingsController } from "./preferences";
import "./forges.css";

const icons: Record<string, string> = {
  origin: "cursor-origin",
  tanstack: "tanstack-source",
  bitbucketdc: "bitbucket-data-center",
  azure: "azure-devops",
  linear: "tracker-linear",
  jira: "tracker-jira",
};
export function SourceMark({ kind }: { kind: string }) {
  const url = "/source-control/" + (icons[kind] ?? kind) + ".svg";
  if (kind === "git") return <GitIcon />;
  if (kind === "jj") return <JujutsuIcon />;
  return ["github", "origin", "linear", "jira", "tanstack"].includes(kind) ? (
    <span className="sc-mask" style={{ maskImage: "url(" + url + ")" }} />
  ) : (
    <img src={url} alt="" />
  );
}
function DiscoveryRow({
  id,
  kind,
  title,
  version,
  badge,
  summary,
  active,
  control,
  initial,
  children,
}: {
  id: string;
  kind: string;
  title: string;
  version?: string;
  badge?: string;
  summary: ReactNode;
  active: boolean;
  control?: ReactNode;
  initial?: boolean;
  children?: ReactNode;
}) {
  const [expanded, toggle] = useState(!!initial);
  return (
    <Row
      {...{ id, title }}
      description={summary}
      icon={
        <span
          className="sc-mark"
          aria-hidden
          data-status={active ? "ready" : kind === "git" ? "missing" : "off"}
        >
          <SourceMark kind={kind} />
        </span>
      }
      mark={
        <>
          {version && <code className="sc-version">{version}</code>}
          {badge && <span className={"sc-badge" + (kind === "jj" ? " sc-soon" : "")}>{t(badge)}</span>}
        </>
      }
      below={expanded && children ? <div className="sc-details">{children}</div> : undefined}
    >
      {children && (
        <button
          className="sc-toggle"
          aria-expanded={expanded}
          aria-label={t("Toggle {label} details", { label: title })}
          onClick={() => toggle(!expanded)}
        >
          <ChevronDown />
        </button>
      )}
      {control}
    </Row>
  );
}
type Scan = { status: SourceControlStatus; hosts: GitHubHost[]; accounts: ForgeAccount[] };
export function SourceControl({
  controller,
  projects,
  target,
}: {
  controller: SettingsController;
  projects: Project[];
  target?: string;
}) {
  const [scan, setScan] = useState<Scan>();
  const [busy, rescan] = useState(true);
  const [error, setError] = useState("");
  const prefs = resolvePreferences(controller.stored, "device");
  const offered = prefs.offeredSourceControlProviders;
  const refresh = () => rescan(true);
  useEffect(() => {
    window.addEventListener("focus", refresh);
    window.addEventListener("github-accounts-changed", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("github-accounts-changed", refresh);
    };
  }, []);
  useEffect(() => {
    if (!busy) return;
    let current = true;
    Promise.all([call("sourceControl"), call("githubHosts"), call("forgeAccounts")])
      .then(([status, hosts, accounts]) => {
        if (current) {
          setScan({ status, hosts, accounts });
          setError("");
        }
      })
      .catch((e) => current && setError(String(e)))
      .finally(() => current && rescan(false));
    return () => {
      current = false;
    };
  }, [busy]);
  useEffect(() => {
    if (!scan || !target) return;
    document.getElementById("pref-" + target)?.scrollIntoView({ block: "center" });
  }, [!!scan, target]);
  const action = (
    <button
      data-tip
      disabled={busy}
      aria-label={t("Rescan Git and hosting integrations")}
      onClick={refresh}
    >
      <RefreshCw className={busy ? "spin" : ""} />
    </button>
  );
  if (!scan)
    return error ? (
      <Group title={t("Server environment")} action={action}>
        <div className="pref-empty">
          <h3>{t("Could not scan the server environment")}</h3>
          <p role="alert">{error}</p>
          <button className="pref-action" onClick={refresh}>
            {t("Scan")}
          </button>
        </div>
      </Group>
    ) : (
      <>
        {["Version Control", "Source control providers", "Issue trackers"].map((title, i) => (
          <Group key={title} title={t(title)} action={i === 0 ? action : null}>
            <div className="sc-loading" />
            <div className="sc-loading" />
          </Group>
        ))}
      </>
    );
  const { status, accounts } = scan;
  const update = (accounts: ForgeAccount[]) => setScan((old) => old && { ...old, accounts });
  const forms = { controller, projects, update };
  const hub = scan.hosts.find((item) => item.host === "github.com");
  const enabled = scan.hosts.find((host) => !host.disabled);
  const account =
    (hub?.disabled ? undefined : status.account) ?? enabled?.saved ?? enabled?.chosen ?? enabled?.active;
  return (
    <>
      <Group title={t("Version Control")} action={action}>
        <DiscoveryRow
          id="git"
          kind="git"
          title="Git"
          version={status.git}
          active={!!status.git}
          summary={t(
            status.git
              ? "Available"
              : "Not available on this server: Install Git to use source control and worktrees.",
          )}
          control={
            <Switch disabled checked={!!status.git} onChange={() => {}} label={t("Git availability")} />
          }
        />
        <DiscoveryRow
          id="jj"
          kind="jj"
          title="Jujutsu"
          version={status.jj}
          active={false}
          badge="Coming Soon"
          summary={t("Support for Jujutsu is coming soon.")}
        />
        {error && <p role="alert">{error}</p>}
      </Group>
      <Group title={t("Source control providers")}>
        {codeHosts.map((kind) => {
          const id =
            kind === "github" ? "github" : kind === "origin" ? "cursor-origin" : "forge-" + kind;
          const title =
            kind === "github" ? "GitHub" : kind === "origin" ? "Cursor Origin" : services[kind].name;
          const mine = accounts.filter((item) => item.service === kind);
          const login =
            kind === "github" ? account : kind === "origin" ? status.origin?.account : mine[0]?.login;
          const hint =
            kind === "github"
              ? hub?.disabled && !enabled
                ? "Every GitHub host is turned off."
                : "Available. Save a GitHub token, set GH_TOKEN, or sign in with gh auth login."
              : kind === "origin"
                ? status.origin
                  ? "Cursor Origin is not authenticated on this server. Run origin auth login."
                  : "Not available on this server: Install the Origin CLI, then run origin auth login."
                : kind === "bitbucket"
                  ? "Available. Add a Bitbucket token in Settings → Source control & issues."
                  : "Available. " + services[kind].offers;
          return (
            <DiscoveryRow
              key={kind}
              {...{ id, kind, title }}
              active={!!login}
              initial={target === id}
              version={kind === "github" ? status.gh : undefined}
              badge={!login ? "Not authenticated" : undefined}
              summary={
                login ? (
                  <>
                    {t("Authenticated as")} <Masked value={login} />
                    {mine.length > 1 && " · +" + (mine.length - 1)}
                  </>
                ) : (
                  t(hint)
                )
              }
              control={
                <span data-tip={t("Offer when adding or publishing a project")}>
                  <Switch
                    label={t("Offer {label} when adding or publishing a project", { label: title })}
                    checked={offered[kind] ?? kind === "github"}
                    disabled={isDecided(controller.stored.policy, "offeredSourceControlProviders")}
                    onChange={(enabled) =>
                      controller.write("device", {
                        offeredSourceControlProviders: { ...offered, [kind]: enabled },
                      })
                    }
                  />
                </span>
              }
            >
              {kind === "github" ? (
                <GithubAccounts app={status.githubApp} hosts={scan.hosts} changed={refresh} />
              ) : kind === "origin" ? null : (
                <ForgeDetails {...forms} service={kind} accounts={mine} />
              )}
            </DiscoveryRow>
          );
        })}
      </Group>
      <Group title={t("Issue trackers")}>
        {(["linear", "jira"] as const).map((kind) => {
          const mine = accounts.filter((item) => item.service === kind);
          const id = "forge-" + kind;
          const linked = Object.values(prefs.issueBindings).filter((list) =>
            list.some((binding) => mine.some((item) => item.site === "https://" + binding.host)),
          ).length;
          const title = services[kind].name;
          const noun = kind === "linear" ? "team" : "project";
          return (
            <DiscoveryRow
              key={kind}
              {...{ id, kind, title }}
              active={!!mine.length}
              initial={target === id}
              version={mine[0]?.site.replace(/^https?:\/\//, "")}
              summary={
                mine.length ? (
                  <>
                    Connected as <Masked value={mine[0].login} /> ·{" "}
                    {linked
                      ? linked + " project" + (linked === 1 ? "" : "s") + " linked"
                      : "no projects linked yet. Link one to a " +
                        title +
                        " " +
                        noun +
                        " to list its issues."}
                  </>
                ) : (
                  t(
                    kind === "linear"
                      ? "Not connected. Add your personal API key to list its issues."
                      : "Not connected. Add your API token to list its issues.",
                  )
                )
              }
            >
              <ForgeDetails {...forms} service={kind} accounts={mine} />
            </DiscoveryRow>
          );
        })}
      </Group>
    </>
  );
}
