import { useEffect, useState } from "react";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { McpServerEntry, McpStatus } from "../../../packages/mcp";
import { call } from "../api";
import { ConfirmDialog } from "../dialogs";
import type { ProjectActions } from "../workspace";
import { Group, Row, Switch } from "./Controls";
import { McpServerDialog } from "./McpServerDialog";
import "./mcp.css";

const agents = { codex: "Codex", claude: "Claude Code" };
const SHOWN_TOOLS = 12;

function Status({ status }: { status: McpStatus }) {
  const agent = agents[status.provider];
  if (status.state === "failed")
    return (
      <p className="mcp-failed">
        Failed in {agent}: {status.error}
      </p>
    );
  if (status.state === "unreported")
    return <p>{agent} got it and reported no problem. It doesn't say which tools it found.</p>;
  const { tools } = status;
  const more = tools.length - SHOWN_TOOLS;
  return (
    <p>
      Started in {agent} · {tools.length === 1 ? "1 tool" : `${tools.length} tools`}
      {tools.length > 0 && ": " + tools.slice(0, SHOWN_TOOLS).join(", ")}
      {more > 0 && ` and ${more} more`}
    </p>
  );
}

export function McpServers({ projects }: { projects: ProjectActions }) {
  const [servers, setServers] = useState<McpServerEntry[]>();
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState("");
  const [editing, edit] = useState<{ server?: McpServerEntry }>();
  const [removing, remove] = useState<McpServerEntry>();
  useEffect(() => {
    if (!loading) return;
    let active = true;
    call("mcpServers")
      .then((next) => active && setServers(next))
      .catch((error: Error) => active && setFailure(error.message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [loading]);
  const known = [...projects.list, ...projects.archived];
  const scope = ({ project }: McpServerEntry) =>
    project === undefined
      ? "All projects"
      : (known.find((item) => item.id === project)?.name ?? project + " (not in your list)");
  function toggle({ id }: McpServerEntry, enabled: boolean) {
    setFailure("");
    call("enableMcpServer", id, enabled)
      .then(setServers)
      .catch((error: Error) => setFailure(error.message));
  }
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      <Group
        title="Your servers"
        action={
          <button
            data-tip
            aria-label="Refresh server status"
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
        {servers?.map((server) => {
          const { id, name, enabled, transport, statuses } = server;
          return (
            <div key={id} id={"pref-mcp-" + name} tabIndex={-1} className="pref-row">
              <div className="mcp-server">
                <h3>
                  {name}
                  <small>{scope(server)}</small>
                </h3>
                <p>
                  <code>
                    {transport.type === "http"
                      ? transport.url
                      : [transport.command, ...transport.args].join(" ")}
                  </code>
                </p>
                {!enabled ? (
                  <p>Off. Agents don't get it.</p>
                ) : statuses.length ? (
                  statuses.map((status) => <Status key={status.provider} status={status} />)
                ) : (
                  <p>Starts with the next agent turn.</p>
                )}
              </div>
              <div className="pref-control pj-controls">
                <Switch
                  title={"Use " + name}
                  value={enabled}
                  update={(enabled) => toggle(server, enabled)}
                />
                <button data-tip aria-label={"Edit " + name} onClick={() => edit({ server })}>
                  <Pencil />
                </button>
                <button data-tip aria-label={"Remove " + name} onClick={() => remove(server)}>
                  <Trash2 />
                </button>
              </div>
            </div>
          );
        })}
        <Row
          id="mcp-add"
          title="Add a server"
          description="An MCP server gives agents more tools, such as your issue tracker or a database. Only servers you add here are used, never ones a project folder names."
        >
          <button className="pref-action" disabled={!servers} onClick={() => edit({})}>
            <Plus />
            Add server…
          </button>
        </Row>
      </Group>
      <Group title="What each permission mode allows">
        <Row
          id="mcp-claude"
          title="Claude Code"
          description="Supervised and Auto-accept edits ask before every MCP tool. In Auto, Claude's own safety check decides. Full access runs them without asking."
        />
        <Row
          id="mcp-codex"
          title="Codex"
          description="Codex can't ask for approval here. Supervised and Auto-accept edits refuse every MCP tool. In Auto, Codex's own reviewer decides. Full access runs them without asking."
        />
        <Row
          id="mcp-plan"
          title="Plan and compare"
          description="These turns only read, so they start no MCP servers."
        />
      </Group>
      {editing && servers && (
        <McpServerDialog
          server={editing.server}
          taken={servers.filter(({ id }) => id !== editing.server?.id).map(({ name }) => name)}
          projects={known}
          save={async (input) => setServers(await call("saveMcpServer", input))}
          close={() => edit(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          dialog={{
            title: `Remove ${removing.name}?`,
            description: "Agents stop getting it, and its saved secrets are deleted.",
            confirmLabel: "Remove server",
            destructive: true,
            onConfirm: async () => setServers(await call("removeMcpServer", removing.id)),
          }}
          close={() => remove(undefined)}
        />
      )}
    </>
  );
}
