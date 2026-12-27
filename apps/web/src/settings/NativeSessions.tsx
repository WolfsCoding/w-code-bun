import { createContext, useContext, useEffect, useState } from "react";
import type {
  AcpAction,
  AcpManagement,
  NativeSession,
  NativeProvider,
} from "@w-code/agents/acpManagement";
import type { Project, Thread } from "@w-code/contracts";
import { call } from "../app/api";
import { createThread } from "../app/state";
import { readCli } from "../agents/probes";
import { forgetModels } from "../chat/useModels";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";
import { ConfirmDialog, type Confirmation } from "../ui/dialogs";
import { Group, Row } from "./Controls";

type Workspace = { projects: Project[]; threads: Thread[]; add: (thread: Thread) => void };
export const NativeWorkspace = createContext<Workspace | null>(null);

/** Only agents which advertise ACP management methods have these sections. */
export function NativeSessions({ account, preferred }: { account: string; preferred?: string }) {
  const workspace = useContext(NativeWorkspace);
  const [caps, show] = useState<AcpManagement>();
  const [chosen, select] = useState(preferred);
  useEffect(() => {
    let active = true;
    call("manageAcp", account, null, { kind: "probe" }).then(
      (result) => {
        if (active) show(result);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [account]);
  if (!workspace || !caps || !(caps.list || caps.logout || caps.providers)) return null;
  const project = workspace.projects.find((p) => p.id === chosen) ?? workspace.projects[0];
  return <Management key={project?.id} {...{ account, workspace, project, select, caps }} />;
}

type Run = (action: AcpAction) => Promise<boolean>;
function Management({
  account,
  workspace,
  project,
  select,
  caps,
}: {
  account: string;
  workspace: Workspace;
  project?: Project;
  select: (id: string) => void;
  caps: AcpManagement;
}) {
  const [sessions, show] = useState<NativeSession[]>();
  const [cursor, next] = useState<string>();
  const [providers, configure] = useState<NativeProvider[]>();
  const [busy, wait] = useState(false);
  const [failure, report] = useState("");
  const [question, ask] = useState<Confirmation>();
  const run: Run = async (action) => {
    if (busy) return false;
    wait(true);
    report("");
    try {
      const send = (request: AcpAction) => call("manageAcp", account, project?.id ?? null, request);
      const result = await send(action);
      switch (action.kind) {
        case "list": {
          const all = [...(action.cursor ? (sessions ?? []) : []), ...(result.sessions ?? [])];
          show([...new Map(all.map((item) => [item.sessionId, item])).values()]);
          next(result.nextCursor);
          break;
        }
        case "delete":
          show((items) => items?.filter((item) => item.sessionId !== action.sessionId));
          break;
        case "logout":
          show(undefined);
          next(undefined);
          configure(undefined);
          break;
        case "providers":
          configure(result.configurations);
          break;
        default:
          configure((await send({ kind: "providers" })).configurations);
      }
      if (["logout", "set", "disable"].includes(action.kind)) {
        forgetModels(account);
        void readCli(account);
      }
      return true;
    } catch (error) {
      report(
        action.kind === "set"
          ? t("Could not configure the provider. Check the URL and headers.")
          : (error as Error).message,
      );
      return false;
    } finally {
      wait(false);
    }
  };
  const confirm = (title: string, label: string, action: AcpAction) =>
    ask({
      title,
      description:
        action.kind === "delete"
          ? t("This deletes the conversation from the agent. This cannot be undone.")
          : action.kind === "disable"
            ? t("The agent will stop using this provider.")
            : t("Sign in again before using this agent."),
      confirmLabel: label,
      destructive: true,
      onConfirm: async () => {
        await run(action);
      },
    });
  const projectMenu = project && workspace.projects.length > 1 && (
    <Select
      label={t("Project for ACP sessions")}
      value={project.id}
      onChange={select}
      options={workspace.projects.map((item) => [item.id, item.name] as const)}
    />
  );
  return (
    <>
      <Group
        title={caps.list || caps.logout ? t("Native sessions") : t("Agent providers")}
        description={caps.list ? t("Resume agent-owned conversations as W Code threads.") : undefined}
        action={
          caps.logout && (
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => confirm(t("Log out of this agent?"), t("Log out"), { kind: "logout" })}
            >
              {t("Log out")}
            </Button>
          )
        }
      >
        {project ? (
          <>
            {caps.list && (
              <Row
                id="native-sessions"
                title={project.name}
                description={sessions?.length === 0 ? t("No sessions found") : undefined}
              >
                {projectMenu}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => run({ kind: "list" })}
                >
                  {sessions ? t("Refresh") : t("List sessions")}
                </Button>
              </Row>
            )}
            {sessions?.map(({ sessionId, title }, index) => {
              const imported = workspace.threads.some(
                (thread) =>
                  thread.account === account &&
                  thread.project === project.id &&
                  thread.sessionId === sessionId,
              );
              return (
                <Row
                  key={sessionId}
                  id={"native-session-" + index}
                  title={title || sessionId}
                  description={title ? sessionId : undefined}
                >
                  {caps.resume && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={imported || busy}
                      onClick={() =>
                        workspace.add({
                          ...createThread("acp", { project: project.id }),
                          account,
                          sessionId,
                          title: title || sessionId,
                          imported: JSON.stringify(["acp", account, project.id, sessionId]),
                        })
                      }
                    >
                      {imported ? t("Imported") : t("Import")}
                    </Button>
                  )}
                  {caps.delete && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy || imported}
                      onClick={() =>
                        confirm(
                          t('Permanently delete native ACP session "{name}"?', {
                            name: title || sessionId,
                          }),
                          t("Delete"),
                          { kind: "delete", sessionId },
                        )
                      }
                    >
                      {t("Delete")}
                    </Button>
                  )}
                </Row>
              );
            })}
            {cursor && (
              <Button disabled={busy} onClick={() => run({ kind: "list", cursor })}>
                {t("Load more")}
              </Button>
            )}
            {caps.providers && (
              <Row
                id="native-providers"
                title={t("Agent providers")}
                description={providers?.length === 0 ? t("No providers found") : undefined}
              >
                {!caps.list && projectMenu}
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => run({ kind: "providers" })}
                >
                  {providers ? t("Refresh") : t("List providers")}
                </Button>
              </Row>
            )}
            {providers?.map((provider) => (
              <Configuration
                key={provider.providerId}
                {...{ provider, busy, run }}
                disable={() =>
                  confirm(
                    t('Disable ACP provider "{name}"?', { name: provider.providerId }),
                    t("Disable"),
                    { kind: "disable", providerId: provider.providerId },
                  )
                }
              />
            ))}
          </>
        ) : (
          <p>{t("Add a project to manage this agent.")}</p>
        )}
        {failure && <p role="alert">{failure}</p>}
      </Group>
      {question && <ConfirmDialog dialog={question} close={() => ask(undefined)} />}
    </>
  );
}

function Configuration({
  provider,
  run,
  busy,
  disable,
}: {
  provider: NativeProvider;
  run: Run;
  busy: boolean;
  disable: () => void;
}) {
  const { providerId, supported, required, current } = provider;
  const [apiType, protocol] = useState(current?.apiType ?? supported[0] ?? "");
  const [baseUrl, url] = useState(current?.baseUrl ?? "");
  const [draft, headers] = useState("");
  const [failure, report] = useState("");
  async function save() {
    report("");
    let parsed;
    if (draft.trim()) {
      try {
        parsed = JSON.parse(draft);
        if (
          !parsed ||
          Array.isArray(parsed) ||
          typeof parsed !== "object" ||
          Object.values(parsed).some((value) => typeof value !== "string")
        )
          throw Error();
      } catch {
        report(t("Enter headers as a JSON object with string values."));
        return;
      }
    }
    if (await run({ kind: "set", providerId, apiType, baseUrl: baseUrl.trim(), headers: parsed }))
      headers("");
  }
  return (
    <div className="provider-native">
      <strong>
        {providerId} · {current ? t("Configured") : t("Not configured")}
        {required && " · " + t("Required")}
      </strong>
      <Select
        label={t("{name} protocol", { name: providerId })}
        value={apiType}
        onChange={protocol}
        options={supported.map((item) => [item, item] as const)}
      />
      <TextField
        aria-label={t("{name} base URL", { name: providerId })}
        value={baseUrl}
        placeholder="https://api.example.com"
        onChange={(e) => url(e.target.value)}
      />
      <TextField
        aria-label={t("{name} write-only headers JSON", { name: providerId })}
        value={draft}
        type="password"
        autoComplete="new-password"
        placeholder={t("Write-only headers JSON")}
        onChange={(e) => headers(e.target.value)}
      />
      {failure && <p role="alert">{failure}</p>}
      <div className="provider-tools">
        <Button disabled={busy || !apiType || !baseUrl.trim()} size="xs" onClick={save}>
          {t("Save")}
        </Button>
        {current && !required && (
          <Button size="xs" variant="outline" disabled={busy} onClick={disable}>
            {t("Disable")}
          </Button>
        )}
      </div>
    </div>
  );
}
