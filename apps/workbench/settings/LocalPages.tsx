import { useState } from "react";
import { ArchiveRestore, PanelTop, RefreshCw } from "lucide-react";
import { version } from "../../../package.json";
import { resolvePreferences } from "../../../packages/preferences";
import type { Info, Project, State } from "../../../packages/protocol";
import { call, callIn } from "../api";
import { Group, ModelInput, Row, type ControlProps } from "./Controls";
import type { Page } from "./catalog";

type Props = ControlProps & {
  page: Page;
  info: Info;
  project?: Project;
  state: State;
  restore: (id: string) => void;
  detected: (providers: Info["providers"]) => void;
  go: (page: Page) => void;
};
export function LocalPages({
  controller,
  scope,
  page,
  info,
  project,
  state,
  restore,
  detected,
  go,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const { stored, write } = controller;
  const prefs = resolvePreferences(stored, scope);
  async function check() {
    setBusy(true);
    try {
      detected((await call("init")).providers);
      setMessage("Provider status refreshed.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  function openFrontend(root: string) {
    setMessage("");
    callIn(root, "openFrontend").catch((error) => setMessage(String(error)));
  }
  const refresh = (
    <button title="Refresh provider status" disabled={busy} onClick={check}>
      <RefreshCw className={busy ? "spin" : ""} />
    </button>
  );
  const archived = state.threads.filter((t) => t.settled);
  const providers = (["codex", "claude"] as const).map((provider) => {
    const title = provider === "codex" ? "Codex" : "Claude Code";
    const id = provider === "codex" ? "codexModel" : "claudeModel";
    const value = prefs[id];
    const found = info.providers[provider];
    const changed = scope === "project" ? Object.hasOwn(stored.project, id) : !!value;
    return (
      <div key={provider} className="pref-provider">
        <img className="provider" alt="" src={"/" + provider + ".svg"} />
        <Row
          id={id}
          title={title}
          description={
            <span className={found ? "pref-found" : ""}>{found ? "CLI detected" : "CLI not found"}</span>
          }
          reset={
            changed && page === "Providers"
              ? () => write(scope, { [id]: scope === "project" ? null : "" })
              : undefined
          }
        >
          {page === "Providers" && (
            <ModelInput
              key={value}
              title={title}
              value={value}
              models={
                provider === "codex"
                  ? ["gpt-6.3-astra", "gpt-6.2-sol"]
                  : ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5"]
              }
              save={(model) => write(scope, { [id]: model })}
            />
          )}
        </Row>
      </div>
    );
  });
  return (
    <>
      {page === "General" && info.desktop && project && (
        <Group title="Desktop">
          <Row
            id="frontend"
            title="Custom frontend"
            description={
              "Choose a trusted folder containing a built index.html. It will have access to " +
              project.name +
              " and your agents."
            }
          >
            <button className="pref-action" onClick={() => openFrontend(project.root)}>
              <PanelTop />
              Open custom frontend…
            </button>
          </Row>
        </Group>
      )}
      {page === "Providers" && (
        <>
          <Group title="Providers" action={refresh}>
            {providers}
          </Group>
          <Group title="New threads">
            <Row
              id="models"
              title="Default models"
              description="Enter a model ID above or leave the field empty to use the current model or CLI default. Each agent uses your local CLI sign-in."
            >
              <button className="pref-action" onClick={() => go("Threads")}>
                Thread settings
              </button>
            </Row>
          </Group>
        </>
      )}
      {page === "Projects" && (
        <Group title="Current project">
          <Row
            id="project"
            title={project?.name ?? "No thread selected"}
            description={project?.root ?? "Select a thread to change the settings of its project."}
          />
          <Row
            id="project-settings"
            title="Project overrides"
            description="Select this project in Providers, Threads or Keybindings to override the defaults for all projects."
          >
            <button className="pref-action" onClick={() => go("Providers")}>
              Providers
            </button>
          </Row>
        </Group>
      )}
      {page === "Environments" && (
        <Group title="Environments">
          <Row
            id="local"
            title="Local"
            description={info.desktop ? "Desktop workspace" : "Local web workspace"}
          >
            <button className="pref-action" onClick={() => go("Providers")}>
              Manage providers
            </button>
          </Row>
        </Group>
      )}
      {page === "Maintenance" && (
        <section id="pref-diagnostics" tabIndex={-1}>
          <Group title="Diagnostics" action={refresh}>
            {providers}
            <Row id="storage" title="Workspace storage" description="Local SQLite profile">
              {state.threads.length} threads
            </Row>
          </Group>
        </section>
      )}
      {page === "About" && (
        <Group title="About">
          <Row
            id="about"
            title={"W Code Bun " + version}
            description={info.desktop ? "Electrobun desktop" : "Web workbench"}
          >
            <img src="/mark.svg" className="brand" alt="W Code" />
          </Row>
        </Group>
      )}
      {page === "Archive" && (
        <section id="pref-archive" tabIndex={-1}>
          <Group title="Archived threads">
            {archived.length ? (
              archived.map((t) => (
                <Row
                  key={t.id}
                  id={t.id}
                  title={t.title}
                  description={new Date(t.updated).toLocaleString()}
                >
                  <button className="pref-action" onClick={() => restore(t.id)}>
                    <ArchiveRestore />
                    Restore
                  </button>
                </Row>
              ))
            ) : (
              <Row
                id="empty"
                title="No archived threads"
                description="Settled threads from this project appear here."
              />
            )}
          </Group>
        </section>
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}
