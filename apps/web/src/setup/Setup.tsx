// Follows the Welcome page of T3 Code: agents first, then a project. One ready agent is enough.
import { useEffect, useRef, useState } from "react";
import { Check, Copy, FolderPlus, RefreshCw, Smartphone } from "@w-code/icons";
import type { CliAction, CliInfo, CliRun } from "@w-code/agents/clis";
import { providerInfo } from "@w-code/agents/providers";
import type { AgentStatus, Project } from "@w-code/contracts";
import { checkAccounts, useAccounts } from "../agents/accounts";
import { CliOutput, useCliRun } from "../agents/CliOutput";
import { call } from "../app/api";
import { allowsProvider } from "@w-code/policy";
import { forgetModels } from "../chat/useModels";
import { usePolicy } from "../policy/Managed";
import { ProjectIcon } from "../projects/ProjectIcon";
import "./setup.css";

const windows = navigator.platform.startsWith("Win");
const known = ["codex", "claude", "antigravity"] as const;
type Known = (typeof known)[number];
/** What is known of an agent, with `off` for one that Settings turned off. */
type State = AgentStatus & { off?: boolean };
// A CLI that did not say is not known to need anything, so it does not hold the user up.
const ready = (state?: State) => !!state?.installed && !state.off && state.signedIn !== false;
/** What brings an agent further: its installer, or the first of its sign-ins. */
const nextStep = (info?: CliInfo) =>
  info?.actions.find(({ kind }) => kind === "install") ??
  (info?.signedIn === true ? undefined : info?.actions.find(({ kind }) => kind === "signIn"));

function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="setup-command">
      <code>{command}</code>
      <button
        aria-label={`Copy command: ${command}`}
        onClick={() =>
          navigator.clipboard.writeText(command).then(
            () => setCopied(true),
            () => {},
          )
        }
      >
        {copied ? <Check /> : <Copy />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

type AgentProps = {
  id: Known;
  state?: State;
  info?: CliInfo;
  /** The command that runs for this agent, or the last one that failed. */
  run?: CliRun;
  /** Another command runs, and there is only one at a time. */
  busy: boolean;
  setUp: (action?: CliAction) => void;
  reply: (line: string) => void;
  stop: () => void;
};
function Agent({ id, state, info, run, busy, setUp, reply, stop }: AgentProps) {
  const { name } = providerInfo[id];
  const running = run?.status === "running";
  // One that cannot tell its sign-in is ready, but may still need it.
  const next = ready(state) && state?.signedIn ? undefined : nextStep(info);
  const others = info?.actions.filter((action) => action.kind === "signIn" && action !== next) ?? [];
  const text = !state
    ? "Checking…"
    : state.off
      ? "Turned off"
      : !state.installed
        ? "Not installed"
        : state.signedIn === undefined
          ? "Installed. Its sign-in could not be checked."
          : state.signedIn
            ? "Installed and signed in"
            : "Installed, not signed in";
  return (
    <li className="setup-row" aria-label={name}>
      <img className="provider" alt="" src={`/${id}.svg`} />
      <div>
        <h3>{name}</h3>
        <p className={ready(state) ? "setup-ready" : ""}>
          {ready(state) && <Check />}
          {text}
        </p>
        {run && <CliOutput run={run} reply={reply} />}
        {!running && next && (
          <>
            <p>
              {next.kind === "install"
                ? windows
                  ? "Set up runs this in PowerShell and then signs you in. You can also do it yourself."
                  : "Set up runs this in a shell and then signs you in. You can also do it yourself."
                : "Sign in runs this and opens a page in your browser. You can also do it yourself."}
            </p>
            <CommandLine command={next.line ?? next.command} />
            {next.kind === "signIn" && others.length > 0 && (
              <p className="setup-others">
                {others.map((action) => (
                  <button key={action.command} disabled={busy} onClick={() => setUp(action)}>
                    {action.label}
                  </button>
                ))}
              </p>
            )}
          </>
        )}
      </div>
      {running ? (
        <button className="setup-action" onClick={stop}>
          Stop
        </button>
      ) : state?.off ? (
        <button className="setup-action" onClick={() => setUp()}>
          Turn on
        </button>
      ) : (
        next && (
          <button className="setup-action" disabled={busy} onClick={() => setUp(next)}>
            {next.kind === "install" ? "Set up" : "Sign in"}
          </button>
        )
      )}
    </li>
  );
}

type Props = {
  projects: Project[];
  addProject: () => void;
  openImport: () => void;
  connect?: () => void;
  close: () => void;
  report: (error: unknown) => void;
};
export function Setup({
  projects,
  addProject,
  openImport,
  connect,
  close,
  report,
}: Props) {
  const policy = usePolicy();
  const accounts = useAccounts();
  const agents = known.filter((id) => allowsProvider(policy, id));
  const [statuses, setStatuses] = useState<Partial<Record<Known, AgentStatus>>>();
  const [infos, setInfos] = useState<Partial<Record<Known, CliInfo>>>({});
  /** The ones signed in on this page. Not every CLI can be asked for it. */
  const [signedIn, setSignedIn] = useState<readonly Known[]>([]);
  const [busy, setBusy] = useState(false);
  const checking = useRef(false);
  /** Something changed since the running check began. */
  const outdated = useRef(false);
  const cli = useCliRun(({ account }) => {
    forgetModels(account);
    void check();
  });
  const { run } = cli;
  const running = run?.status === "running";
  function stateOf(id: Known): State | undefined {
    const account = accounts.find((account) => account.id === id);
    if (!statuses || !account) return;
    const { installed, enabled } = account;
    const status = statuses[id] ?? { installed };
    return {
      ...status,
      signedIn: status.signedIn ?? infos[id]?.signedIn ?? (signedIn.includes(id) || undefined),
      off: !enabled,
    };
  }
  const readInfo = async (id: Known) => {
    const info = await call("cliInfo", id);
    setInfos((all) => ({ ...all, [id]: info }));
    return info;
  };
  async function check() {
    outdated.current = checking.current;
    if (checking.current) return;
    checking.current = true;
    setBusy(true);
    try {
      const found = await call("agentStatus");
      // The model picker offers a CLI that was just installed.
      await checkAccounts();
      setStatuses(found);
      await Promise.all(agents.filter((id) => found[id as "codex"]?.signedIn !== true).map(readInfo));
    } catch (error) {
      report(error);
    } finally {
      checking.current = false;
      setBusy(false);
      if (outdated.current) void check();
    }
  }
  /** Turns the agent on, or runs the command of a step. An installed agent goes on to its sign-in. */
  async function setUp(id: Known, action?: CliAction) {
    try {
      if (!action) {
        const { installed: _, ready: __, ...account } = accounts.find((account) => account.id === id)!;
        await call("saveAccount", { ...account, enabled: true });
        await checkAccounts();
        await readInfo(id);
        return;
      }
      const end = await cli.start(id, action.command);
      if (end?.status !== "done") return;
      if (action.kind === "signIn") return setSignedIn((all) => [...all, id]);
      const next = nextStep(await readInfo(id));
      if (next?.kind === "signIn") await setUp(id, next);
    } catch (error) {
      report(error);
    }
  }
  const count = agents.filter((id) => ready(stateOf(id))).length;
  useEffect(() => void check(), []);
  useEffect(() => {
    // The user comes back from the browser or a terminal an agent was signed in with.
    if (count === agents.length || running) return;
    const again = () => void check();
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, [count, running]);
  function start() {
    call("finishSetup").catch(report);
    close();
  }
  return (
    <section className="setup scroll" aria-label="Welcome">
      <div className="setup-page">
        <header>
          <h1>
            {count ? "You’re set." : "Set up your agents."}{" "}
            <span>
              {count
                ? `${count} agent${count === 1 ? "" : "s"} ready.`
                : "W Code runs the agents on this computer. One is enough to start."}
            </span>
          </h1>
        </header>
        <section aria-label="Agents">
          <div className="setup-title">
            <h2>Agents</h2>
            <button disabled={busy || running} onClick={() => void check()}>
              <RefreshCw className={busy ? "spin" : ""} />
              Check again
            </button>
          </div>
          <ul>
            {agents.map((id) => (
              <Agent
                key={id}
                id={id}
                state={stateOf(id)}
                info={infos[id]}
                run={run?.account === id && run.status !== "done" ? run : undefined}
                busy={running}
                setUp={(action) => void setUp(id, action)}
                reply={cli.reply}
                stop={cli.stop}
              />
            ))}
          </ul>
          {cli.failure && <p role="alert">{cli.failure}</p>}
        </section>
        <section aria-label="Projects">
          <div className="setup-title">
            <h2>Projects</h2>
            <button disabled={running} onClick={openImport}>
              Import projects
            </button>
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
                <h3>{projects.length ? "Add another project" : "Add your first project"}</h3>
                <p>Open a folder, clone a repository or start a new project.</p>
              </div>
              <button className="setup-action" onClick={addProject}>
                Add project…
              </button>
            </li>
          </ul>
        </section>
        {connect && (
          <section aria-label="Mobile app">
            <div className="setup-row">
              <Smartphone />
              <div>
                <h3>Mobile app</h3>
                <p>Connect to your server from your phone or tablet.</p>
              </div>
              <button className="setup-action" disabled={running} onClick={connect}>
                Set up your phone
              </button>
            </div>
          </section>
        )}
        <footer>
          <p>You can open this page again under Settings → About.</p>
          <button className={count ? "setup-action setup-primary" : "setup-action"} onClick={start}>
            {count ? "Start" : "Start without an agent"}
          </button>
        </footer>
      </div>
    </section>
  );
}
