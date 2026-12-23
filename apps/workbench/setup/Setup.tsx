// Follows the Welcome page of T3 Code: agents first, then a project. One ready agent is enough.
import { useEffect, useRef, useState } from "react";
import { Check, Copy, FolderPlus, RefreshCw } from "lucide-react";
import type { AgentStatus, Info, Project } from "../../../packages/protocol";
import { languages, type Language } from "../../../packages/preferences/languages";
import { call } from "../api";
import { allowsProvider } from "../../../packages/policy";
import { counted, t } from "../i18n";
import { usePolicy } from "../policy/Managed";
import { ProjectIcon } from "../projects/ProjectIcon";
import { Select } from "../ui/Select";
import "./setup.css";

type Provider = keyof Info["providers"];
type Statuses = Record<Provider, AgentStatus>;
const windows = navigator.platform.startsWith("Win");
// The vendors' own installers and sign-in commands.
const known: { id: Provider; name: string; install: string; signIn: string }[] = [
  {
    id: "codex",
    name: "Codex",
    install: windows
      ? "irm https://chatgpt.com/codex/install.ps1 | iex"
      : "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    signIn: "codex login",
  },
  {
    id: "claude",
    name: "Claude Code",
    install: windows
      ? "irm https://claude.ai/install.ps1 | iex"
      : "curl -fsSL https://claude.ai/install.sh | bash",
    signIn: "claude auth login",
  },
];
// A CLI that did not say is not known to need anything, so it does not hold the user up.
const ready = (status?: AgentStatus) => !!status?.installed && status.signedIn !== false;

function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="setup-command">
      <code>{command}</code>
      <button
        aria-label={t("Copy command: {command}", { command })}
        onClick={() =>
          navigator.clipboard.writeText(command).then(
            () => setCopied(true),
            () => {},
          )
        }
      >
        {copied ? <Check /> : <Copy />}
        {copied ? t("Copied") : t("Copy")}
      </button>
    </div>
  );
}

function Agent({ agent, status }: { agent: (typeof known)[number]; status?: AgentStatus }) {
  const { id, name } = agent;
  const state = !status
    ? t("Checking…")
    : !status.installed
      ? t("Not installed")
      : status.signedIn === undefined
        ? t("Installed. Its sign-in could not be checked.")
        : status.signedIn
          ? t("Installed and signed in")
          : t("Installed, not signed in");
  return (
    <li className="setup-row" aria-label={name}>
      <img className="provider" alt="" src={`/${id}.svg`} />
      <div>
        <h3>{name}</h3>
        <p className={ready(status) ? "setup-ready" : ""}>
          {ready(status) && <Check />}
          {state}
        </p>
        {status && !ready(status) && (
          <>
            <p>
              {status.installed
                ? t("Run this in a terminal and follow the sign-in page it opens.")
                : windows
                  ? t("Run this in PowerShell to install it.")
                  : t("Run this in a terminal to install it.")}
            </p>
            <CommandLine command={status.installed ? agent.signIn : agent.install} />
          </>
        )}
      </div>
    </li>
  );
}

type Props = {
  language: "system" | Language;
  setLanguage: (language: "system" | Language) => void;
  projects: Project[];
  addProject: () => void;
  /** Tells the workbench which CLIs are there now. */
  detected: (providers: Info["providers"]) => void;
  close: () => void;
  report: (error: unknown) => void;
};
export function Setup({ language, setLanguage, projects, addProject, detected, close, report }: Props) {
  const policy = usePolicy();
  const agents = known.filter(({ id }) => allowsProvider(policy, id));
  const [statuses, setStatuses] = useState<Statuses>();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  async function check() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const next = await call("agentStatus");
      setStatuses(next);
      detected({ codex: next.codex.installed, claude: next.claude.installed });
    } catch (error) {
      report(error);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const count = agents.filter(({ id }) => ready(statuses?.[id])).length;
  useEffect(() => void check(), []);
  useEffect(() => {
    // The user comes back from the terminal an agent was installed or signed in with.
    if (count === agents.length) return;
    const again = () => void check();
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, [count]);
  function start() {
    call("finishSetup").catch(report);
    close();
  }
  return (
    <section className="setup scroll" aria-label={t("Welcome")}>
      <div className="setup-page">
        <header>
          <h1>
            {count ? t("You’re set.") : t("Set up your agents.")}{" "}
            <span>
              {count
                ? counted(count, "{count} agent ready.", "{count} agents ready.")
                : t("W Code runs the agents on this computer. One is enough to start.")}
            </span>
          </h1>
          <Select
            label={t("Language")}
            value={language}
            options={[
              ["system", t("System language")] as const,
              ...(Object.entries(languages) as [Language, string][]),
            ]}
            onChange={setLanguage}
          />
        </header>
        <section aria-label={t("Agents")}>
          <div className="setup-title">
            <h2>{t("Agents")}</h2>
            <button disabled={busy} onClick={() => void check()}>
              <RefreshCw className={busy ? "spin" : ""} />
              {t("Check again")}
            </button>
          </div>
          <ul>
            {agents.map((agent) => (
              <Agent key={agent.id} agent={agent} status={statuses?.[agent.id]} />
            ))}
          </ul>
        </section>
        <section aria-label={t("Projects")}>
          <div className="setup-title">
            <h2>{t("Projects")}</h2>
          </div>
          <ul>
            {projects.map((project) => (
              <li key={project.id} className="setup-row" aria-label={project.name}>
                <ProjectIcon project={project} />
                <div>
                  <h3>{project.name}</h3>
                  <p>{project.root}</p>
                </div>
              </li>
            ))}
            <li className="setup-row">
              <FolderPlus />
              <div>
                <h3>{projects.length ? t("Add another project") : t("Add your first project")}</h3>
                <p>{t("Open a folder, clone a repository or start a new project.")}</p>
              </div>
              <button className="setup-action" onClick={addProject}>
                {t("Add project…")}
              </button>
            </li>
          </ul>
        </section>
        <footer>
          <p>{t("You can open this page again under Settings → About.")}</p>
          <button className={count ? "setup-action setup-primary" : "setup-action"} onClick={start}>
            {count ? t("Start") : t("Start without an agent")}
          </button>
        </footer>
      </div>
    </section>
  );
}
