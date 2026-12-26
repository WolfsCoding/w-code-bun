import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Globe, Pencil, Plus, RefreshCw, Terminal, Trash2 } from "@w-code/icons";
import { providerNames } from "@w-code/agents/providers";
import type { Scope } from "@w-code/preferences";
import {
  canSignIn,
  covers,
  type FoundServer,
  type McpServerEntry,
  type McpServerInput,
  type McpStatus,
} from "@w-code/mcp";
import { counted, t } from "../i18n";
import { call } from "../app/api";
import { Logo } from "../chat/Controls";
import { ConfirmDialog } from "../ui/dialogs";
import type { ProjectActions } from "../app/workspace";
import { Choice, Group, Row } from "./Controls";
import { McpServerDialog } from "./McpServerDialog";
import type { SettingsController } from "./preferences";
import { ToolApprovals } from "./ToolApprovals";
import "./mcp.css";

const SHOWN_TOOLS = 12;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Status({ status }: { status: McpStatus }) {
  const agent = providerNames[status.provider];
  if (status.state === "failed")
    return (
      <p className="mcp-failed">{t("Failed in {agent}: {error}", { agent, error: status.error })}</p>
    );
  if (status.state === "unreported")
    return (
      <p>
        {t("{agent} got it and reported no problem. It doesn't say which tools it found.", { agent })}
      </p>
    );
  const { tools } = status;
  const more = tools.length - SHOWN_TOOLS;
  const list = tools.slice(0, SHOWN_TOOLS).join(", ");
  return (
    <p>
      {counted(tools.length, "Started in {agent} · {count} tool", "Started in {agent} · {count} tools", {
        agent,
      })}
      {list && ": " + (more > 0 ? t("{list} and {count} more", { list, count: more }) : list)}
    </p>
  );
}

/** Rows under shared headings, as T3 Code lists servers. On a narrow page each row stacks instead. */
function ServerTable({ place, children }: { place?: string; children: ReactNode }) {
  return (
    <div className="mcp-table">
      <div className="mcp-heads" aria-hidden>
        <span>{t("Server")}</span>
        <span>{t("Address or command")}</span>
        <span>{place}</span>
      </div>
      {children}
    </div>
  );
}
function ServerName({ name, type }: { name: string; type: "stdio" | "http" }) {
  const Icon = type === "stdio" ? Terminal : Globe;
  return (
    <h3>
      <Icon />
      <span className="clip" data-tip={name}>
        {name}
      </span>
    </h3>
  );
}

function ServerRow({
  server,
  update,
  fail,
  edit,
  remove,
}: {
  server: McpServerEntry;
  update: (servers: McpServerEntry[]) => void;
  fail: (failure: string) => void;
  edit: () => void;
  remove: () => void;
}) {
  const { id, name, enabled, transport, statuses, signedIn } = server;
  /** Set from the click until the sign-in is over. The page to approve it on comes later. */
  const [signingIn, setSigningIn] = useState<{ page?: string }>();
  const cancelled = useRef(false);
  function run(work: Promise<McpServerEntry[]>) {
    fail("");
    work.then(update).catch((error) => fail(message(error)));
  }
  async function signIn() {
    fail("");
    setSigningIn({});
    cancelled.current = false;
    try {
      const page = await call("signInMcpServer", id);
      setSigningIn({ page });
      window.open(page, "_blank", "noopener,noreferrer");
      update(await call("mcpServerSignedIn", id));
    } catch (error) {
      if (!cancelled.current) fail(`${name}: ${message(error)}`);
    } finally {
      setSigningIn(undefined);
    }
  }
  const address =
    transport.type === "http" ? transport.url : [transport.command, ...transport.args].join(" ");
  return (
    <div id={"pref-mcp-" + name} tabIndex={-1} className="mcp-row">
      <ServerName name={name} type={transport.type} />
      <code className="clip" data-tip={address}>
        {address}
      </code>
      {transport.type === "stdio" && (
        <p className="mcp-local" data-tip={t("Runs on this machine.")}>
          {t("Local")}
        </p>
      )}
      <div className="mcp-state">
        {signingIn ? (
          <p role="status">
            {signingIn.page ? (
              <>
                {t("Approve the sign-in in your browser.")}{" "}
                <a href={signingIn.page} target="_blank" rel="noopener noreferrer">
                  {t("Open the page again")}
                </a>
              </>
            ) : (
              t("Asking the server how to sign in…")
            )}
          </p>
        ) : !enabled ? (
          <p>{t("Off. Agents don't get it.")}</p>
        ) : statuses.length ? (
          statuses.map((status) => <Status key={status.provider} status={status} />)
        ) : (
          signedIn && <p>{t("Signed in.")}</p>
        )}
      </div>
      <div className="pref-control pj-controls">
        {signingIn ? (
          <button
            className="pref-action"
            disabled={!signingIn.page}
            onClick={() => {
              cancelled.current = true;
              call("cancelMcpSignIn", id).catch((error) => fail(message(error)));
            }}
          >
            {t("Cancel")}
          </button>
        ) : (
          canSignIn(server) && (
            <button
              className="pref-action"
              aria-label={
                signedIn ? t("Sign out of {name}", { name }) : t("Sign in to {name}", { name })
              }
              onClick={() => (signedIn ? run(call("signOutMcpServer", id)) : void signIn())}
            >
              {signedIn ? t("Sign out") : t("Sign in")}
            </button>
          )
        )}
        {/* Saved by a version that could turn a server off. */}
        {!enabled && (
          <button
            className="pref-action"
            aria-label={t("Turn on {name}", { name })}
            onClick={() => run(call("enableMcpServer", id, true))}
          >
            {t("Turn on")}
          </button>
        )}
        <button data-tip aria-label={t("Edit {name}", { name })} onClick={edit}>
          <Pencil />
        </button>
        <button data-tip aria-label={t("Remove {name}", { name })} onClick={remove}>
          <Trash2 />
        </button>
      </div>
    </div>
  );
}

/** The servers in the agents' own settings. W Code's agents get one once it is added. */
function AgentServers({
  found,
  servers,
  place,
  add,
}: {
  found: FoundServer[];
  servers: McpServerEntry[];
  place: (server: McpServerInput) => string;
  add: (found: FoundServer) => void;
}) {
  const [agent, setAgent] = useState("all");
  const agents = [...new Set(found.flatMap((item) => item.agents))];
  const from = agents.find((id) => id === agent);
  const shown = from ? found.filter((item) => item.agents.includes(from)) : found;
  return (
    <Group
      title={t("Found in your agents")}
      description={t(
        "Servers in your agents' own settings. W Code's agents only get the ones you add. Their files stay as they are.",
      )}
      action={
        agents.length > 1 && (
          <Choice
            title={t("Show servers from")}
            value={from ?? "all"}
            options={{
              all: t("All agents"),
              ...Object.fromEntries(agents.map((id) => [id, providerNames[id]])),
            }}
            select={setAgent}
          />
        )
      }
    >
      <ServerTable place={t("From")}>
        {shown.map((item, index) => {
          const { name, project, transport } = item.server;
          return (
            <div key={index} className="mcp-row">
              <ServerName name={name} type={transport.type} />
              <code className="clip">
                {transport.type === "http" ? new URL(transport.url).host : transport.command}
              </code>
              <p className="mcp-from">
                {item.agents.map((id) => (
                  <Logo key={id} id={id} />
                ))}
                <span className="clip">
                  {item.agents.map((id) => providerNames[id]).join(", ")}
                  {project !== undefined && " · " + place(item.server)}
                </span>
              </p>
              <div className="pref-control">
                {servers.some((server) => covers(server, item.server)) ? (
                  <small className="mcp-added">
                    <Check />
                    {t("Added")}
                  </small>
                ) : (
                  <button
                    className="pref-action"
                    aria-label={t("Add {name}…", { name })}
                    onClick={() => add(item)}
                  >
                    <Plus />
                    {t("Add…")}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </ServerTable>
    </Group>
  );
}

export function McpServers({
  controller,
  projects,
  scope: selected,
}: {
  controller: SettingsController;
  projects: ProjectActions;
  scope: Scope;
}) {
  const [servers, setServers] = useState<McpServerEntry[]>();
  const [found, setFound] = useState<FoundServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState("");
  const [editing, edit] = useState<{ server?: McpServerEntry; found?: FoundServer }>();
  const [removing, remove] = useState<McpServerEntry>();
  useEffect(() => {
    if (!loading) return;
    let active = true;
    Promise.all([call("mcpServers"), call("findMcpServers")])
      .then(([next, others]) => {
        if (!active) return;
        setServers(next);
        setFound(others);
      })
      .catch((error: Error) => active && setFailure(error.message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [loading]);
  const known = [...projects.list, ...projects.archived];
  const scope = ({ project }: McpServerInput) =>
    project === undefined
      ? t("All projects")
      : (known.find((item) => item.id === project)?.name ??
        t("{project} (not in your list)", { project }));
  // With a project selected, only what its threads get.
  const here = ({ project }: McpServerInput) =>
    selected === "device" || project === undefined || project === controller.edited;
  const listed = servers?.filter(here);
  const others = found.filter(({ server }) => here(server));
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      <Group
        title={t("MCP servers")}
        description={t(
          "More tools for agents, such as your issue tracker or a database. Codex and Claude Code get every server in this list, and no others.",
        )}
        action={
          <div className="mcp-actions">
            <button
              data-tip
              aria-label={t("Refresh server status")}
              disabled={loading}
              onClick={() => {
                setFailure("");
                setLoading(true);
              }}
            >
              <RefreshCw className={loading ? "spin" : ""} />
            </button>
            <button
              id="pref-mcp-add"
              className="pref-action"
              disabled={!servers}
              onClick={() => edit({})}
            >
              <Plus />
              {t("Add server…")}
            </button>
          </div>
        }
      >
        {listed?.length ? (
          <ServerTable>
            {listed.map((server) => (
              <ServerRow
                key={server.id}
                server={server}
                update={setServers}
                fail={setFailure}
                edit={() => edit({ server })}
                remove={() => remove(server)}
              />
            ))}
          </ServerTable>
        ) : (
          <Row
            id="mcp-empty"
            title={t("No MCP servers")}
            description={t("Add one here, or one of those your agents have.")}
          />
        )}
      </Group>
      {servers && others.length > 0 && (
        <AgentServers servers={servers} found={others} place={scope} add={(found) => edit({ found })} />
      )}
      <ToolApprovals projects={projects} />
      {editing && servers && (
        <McpServerDialog
          {...editing}
          taken={servers.filter(({ id }) => id !== editing.server?.id).map(({ name }) => name)}
          projects={known}
          save={async (input) => setServers(await call("saveMcpServer", input))}
          close={() => edit(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          dialog={{
            title: t("Remove {name}?", { name: removing.name }),
            description: t("Agents stop getting it, and its saved secrets and sign-in are deleted."),
            confirmLabel: t("Remove server"),
            destructive: true,
            onConfirm: async () => setServers(await call("removeMcpServer", removing.id)),
          }}
          close={() => remove(undefined)}
        />
      )}
    </>
  );
}
