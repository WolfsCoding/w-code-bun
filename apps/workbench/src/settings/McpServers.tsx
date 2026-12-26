import { useEffect, useRef, useState } from "react";
import { Pencil, Plus, RefreshCw, Trash2 } from "@w-code/icons";
import { providerNames } from "@w-code/agents/providers";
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
import { ConfirmDialog } from "../ui/dialogs";
import type { ProjectActions } from "../app/workspace";
import { Switch } from "../ui/Switch";
import { Group, Row } from "./Controls";
import { McpServerDialog } from "./McpServerDialog";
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

function ServerRow({
  server,
  scope,
  update,
  fail,
  edit,
  remove,
}: {
  server: McpServerEntry;
  scope: string;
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
  return (
    <div id={"pref-mcp-" + name} tabIndex={-1} className="pref-row">
      <div className="mcp-server">
        <h3>
          {name}
          <small>{scope}</small>
        </h3>
        <p>
          <code>
            {transport.type === "http"
              ? transport.url
              : [transport.command, ...transport.args].join(" ")}
          </code>
        </p>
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
          <p>
            {signedIn && t("Signed in.") + " "}
            {t("Starts with the next agent turn.")}
          </p>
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
        <Switch
          label={t("Use {name}", { name })}
          checked={enabled}
          onChange={(enabled) => run(call("enableMcpServer", id, enabled))}
        />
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

export function McpServers({ projects }: { projects: ProjectActions }) {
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
  const offered = found.filter((item) => !servers?.some((server) => covers(server, item.server)));
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      <Group
        title={t("Your servers")}
        action={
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
        }
      >
        {servers?.map((server) => (
          <ServerRow
            key={server.id}
            server={server}
            scope={scope(server)}
            update={setServers}
            fail={setFailure}
            edit={() => edit({ server })}
            remove={() => remove(server)}
          />
        ))}
        <Row
          id="mcp-add"
          title={t("Add a server")}
          description={t(
            "An MCP server gives agents more tools, such as your issue tracker or a database. Only servers you add here are used, never ones a project folder names.",
          )}
        >
          <button className="pref-action" disabled={!servers} onClick={() => edit({})}>
            <Plus />
            {t("Add server…")}
          </button>
        </Row>
      </Group>
      {servers && offered.length > 0 && (
        <Group title={t("Found in your agents")}>
          <p className="mcp-found">
            {t(
              "Servers from your agents' own settings. Adding one copies it here without changing their files.",
            )}
          </p>
          {offered.map((item, index) => {
            const { name, transport } = item.server;
            return (
              <div key={index} className="pref-row">
                <div className="mcp-server">
                  <h3>
                    {name}
                    <small>
                      {item.agents.map((agent) => providerNames[agent]).join(", ")} ·{" "}
                      {scope(item.server)}
                    </small>
                  </h3>
                  <p>
                    <code>
                      {transport.type === "http" ? new URL(transport.url).host : transport.command}
                    </code>
                  </p>
                </div>
                <div className="pref-control">
                  <button
                    className="pref-action"
                    aria-label={t("Add {name}…", { name })}
                    onClick={() => edit({ found: item })}
                  >
                    <Plus />
                    {t("Add…")}
                  </button>
                </div>
              </div>
            );
          })}
        </Group>
      )}
      <ToolApprovals projects={projects} />
      <Group title={t("What each permission mode allows")}>
        <Row
          id="mcp-claude"
          title="Claude Code"
          description={t(
            "Supervised and Auto-accept edits ask before every MCP tool. In Auto, Claude's own safety check decides. Full access runs them without asking.",
          )}
        />
        <Row
          id="mcp-codex"
          title="Codex"
          description={t(
            "Codex can't ask for approval here. Supervised and Auto-accept edits refuse every MCP tool. In Auto, Codex's own reviewer decides. Full access runs them without asking.",
          )}
        />
      </Group>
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
