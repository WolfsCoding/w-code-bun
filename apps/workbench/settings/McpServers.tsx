import { useEffect, useRef, useState } from "react";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { providerNames } from "../../../packages/agents/providers";
import {
  canSignIn,
  covers,
  type FoundServer,
  type McpServerEntry,
  type McpServerInput,
  type McpStatus,
} from "../../../packages/mcp";
import { call } from "../api";
import { ConfirmDialog } from "../dialogs";
import type { ProjectActions } from "../workspace";
import { Group, Row, Switch } from "./Controls";
import { McpServerDialog } from "./McpServerDialog";
import "./mcp.css";

const SHOWN_TOOLS = 12;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Status({ status }: { status: McpStatus }) {
  const agent = providerNames[status.provider];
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
                Approve the sign-in in your browser.{" "}
                <a href={signingIn.page} target="_blank" rel="noopener noreferrer">
                  Open the page again
                </a>
              </>
            ) : (
              "Asking the server how to sign in…"
            )}
          </p>
        ) : !enabled ? (
          <p>Off. Agents don't get it.</p>
        ) : statuses.length ? (
          statuses.map((status) => <Status key={status.provider} status={status} />)
        ) : (
          <p>{signedIn ? "Signed in. " : ""}Starts with the next agent turn.</p>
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
            Cancel
          </button>
        ) : (
          canSignIn(server) && (
            <button
              className="pref-action"
              aria-label={`Sign ${signedIn ? "out of" : "in to"} ${name}`}
              onClick={() => (signedIn ? run(call("signOutMcpServer", id)) : void signIn())}
            >
              {signedIn ? "Sign out" : "Sign in"}
            </button>
          )
        )}
        <Switch
          title={"Use " + name}
          value={enabled}
          update={(enabled) => run(call("enableMcpServer", id, enabled))}
        />
        <button data-tip aria-label={"Edit " + name} onClick={edit}>
          <Pencil />
        </button>
        <button data-tip aria-label={"Remove " + name} onClick={remove}>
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
      ? "All projects"
      : (known.find((item) => item.id === project)?.name ?? project + " (not in your list)");
  const offered = found.filter((item) => !servers?.some((server) => covers(server, item.server)));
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
          title="Add a server"
          description="An MCP server gives agents more tools, such as your issue tracker or a database. Only servers you add here are used, never ones a project folder names."
        >
          <button className="pref-action" disabled={!servers} onClick={() => edit({})}>
            <Plus />
            Add server…
          </button>
        </Row>
      </Group>
      {servers && offered.length > 0 && (
        <Group title="Found in your agents">
          <p className="mcp-found">
            Servers from your agents' own settings. Adding one copies it here without changing their
            files.
          </p>
          {offered.map((item, index) => {
            const { name, transport } = item.server;
            return (
              <div key={index} className="pref-row">
                <div className="mcp-server">
                  <h3>
                    {name}
                    <small>
                      {item.agents.map((agent) => providerNames[agent]).join(", ")} · {scope(item.server)}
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
                    aria-label={`Add ${name}…`}
                    onClick={() => edit({ found: item })}
                  >
                    <Plus />
                    Add…
                  </button>
                </div>
              </div>
            );
          })}
        </Group>
      )}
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
            title: `Remove ${removing.name}?`,
            description: "Agents stop getting it, and its saved secrets and sign-in are deleted.",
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
