import { EnvironmentsPage } from "./Environments";
import { useEffect, useState } from "react";
import { PanelTop, RefreshCw } from "@w-code/icons";
import { t } from "../i18n";
import { resolvePreferences } from "@w-code/preferences";
import type { Info, Project, State } from "@w-code/contracts";
import { call, callIn } from "../app/api";
import { checkAccounts } from "../agents/accounts";
import { FieldControl, Group, Row, type ControlProps } from "./Controls";
import { AppHealth } from "./Diagnostics";
import { NativeWorkspace } from "./NativeSessions";
import { ProviderPanel } from "./ProviderPanel";
import { ProviderStates } from "./Providers";
import { QuotaSources } from "./QuotaSources";
import { StorageUse } from "./Storage";
import { CleanupResult } from "./CleanupResult";
import { TextApis } from "./TextApis";
import {
  threadExtras,
  providerUpdates,
  outsideUsage,
  compactIdle,
  healthCheck,
  type Page,
} from "./catalog";
import { Maintenance, AgentReports } from "./Maintenance";

type Props = ControlProps & {
  page: Page;
  info: Info;
  /** The project whose overrides the scoped pages edit. */
  project?: Project;
  state: State;
  importNative: (thread: State["threads"][number]) => void;
  openProjects: Project[];
  /** The setting a search result asked for. */
  target?: string;
  go: (page: Page, id?: string) => void;
};
export function LocalPages(props: Props) {
  const { controller, scope, page, info, project, state, target, go } = props;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const prefs = resolvePreferences(controller.stored, scope);
  async function check() {
    setBusy(true);
    try {
      await checkAccounts();
      setMessage(t("Provider status refreshed."));
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  function frontend(change: () => Promise<boolean>) {
    setMessage("");
    change().catch((error) => setMessage(String(error)));
  }
  const refresh = (
    <button data-tip aria-label={t("Refresh provider status")} disabled={busy} onClick={check}>
      <RefreshCw className={busy ? "spin" : ""} />
    </button>
  );
  return (
    <>
      {page === "Diagnostics" && info.desktop && (info.frontend || project) && (
        <Group title={t("Desktop")}>
          {info.frontend && (
            <Row
              id="frontend"
              title={t("Custom frontend")}
              description={
                info.frontend.saved
                  ? info.frontend.active
                    ? t("This window shows {folder}", { folder: info.frontend.saved })
                    : t("Not available at the last start: {folder}", { folder: info.frontend.saved })
                  : t(
                      "Replace this workbench with a trusted development server or build folder, such as your own W Code Bun checkout. Your projects, threads and running agents stay.",
                    )
              }
              reset={info.frontend.saved ? () => frontend(() => call("restoreFrontend")) : undefined}
            >
              <button className="pref-action" onClick={() => frontend(() => call("useFrontend"))}>
                <PanelTop />
                {t("Use custom frontend…")}
              </button>
            </Row>
          )}
          {project && (
            <Row
              id="frontend-window"
              title={t("Separate frontend window")}
              description={t(
                "Open a trusted build folder in a window of its own, with its own threads and settings. It will have access to {project} and your agents.",
                { project: project.name },
              )}
            >
              <button
                className="pref-action"
                onClick={() => frontend(() => callIn(project.root, "openFrontend"))}
              >
                <PanelTop />
                {t("Open in new window…")}
              </button>
            </Row>
          )}
        </Group>
      )}
      {page === "Projects" && (
        <Group title={t("Thread defaults")}>
          {threadExtras.map(field => <FieldControl key={field.id} {...{field, controller, scope}} />)}
        </Group>
      )}
      {page === "Providers" && (
        <NativeWorkspace.Provider
          value={{ projects: props.openProjects, threads: state.threads, add: props.importNative }}
        >
          <ProviderPanel {...{ controller, target, scope }} />
        </NativeWorkspace.Provider>
      )}
      {page === "Providers" && <QuotaSources />}
      {page === "Providers" && <TextApis />}
      {page === "Providers" && (
        <Group title={t("Advanced")}>
          <FieldControl field={providerUpdates} controller={controller} scope="device" />
          <FieldControl field={healthCheck} controller={controller} scope="device" />
          <FieldControl field={outsideUsage} controller={controller} scope="device" />
          <FieldControl field={compactIdle} controller={controller} scope="device" />
        </Group>
      )}
      {page === "Environments" && <EnvironmentsPage info={info} target={target} access={()=>go("Sharing & access")} />}
      {page === "Maintenance" && <Maintenance {...{controller, info}} diagnostics={(id) => go("Diagnostics", id)} />}
      {page === "Diagnostics" && (
        <>
          <section id="pref-diagnostics" tabIndex={-1}>
            <Group title={t("Diagnostics")} action={refresh}>
              <ProviderStates />
            </Group>
          </section>
          <StorageUse threads={state.threads.length} />
          {info.worktrees && <CleanupResult />}
          {info.agentFeedback && <AgentReports />}
          <AppHealth desktop={info.desktop} format={prefs.timeFormat} />
        </>
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}
