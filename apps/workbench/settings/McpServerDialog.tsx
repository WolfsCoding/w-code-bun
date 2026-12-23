// Follows T3 Code's McpServerDialog.
import { useState, type FormEvent, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import {
  draftOf,
  inputOf,
  newClient,
  newValue,
  serverProblem,
  type FoundServer,
  type McpDraft,
  type McpServerEntry,
  type McpServerInput,
  type McpValueDraft,
} from "../../../packages/mcp";
import type { Project } from "../../../packages/protocol";
import { Modal } from "../dialogs";
import { Choice } from "./Controls";

const types = { stdio: "Command", http: "URL" } as const;

function Field({ label, problem, children }: { label: string; problem?: string; children: ReactNode }) {
  return (
    <div>
      <label className="pj-picker-field">
        <span className="pj-picker-label">{label}</span>
        {children}
      </label>
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}

type Props = {
  /** The server to edit, or undefined for a new one. */
  server?: McpServerEntry;
  /** A new server to start from, found in an agent's own settings. */
  found?: FoundServer;
  /** The names of the other servers. */
  taken: string[];
  projects: Project[];
  save: (server: McpServerInput) => Promise<void>;
  close: () => void;
};
export function McpServerDialog({ server, found, taken, projects, save, close }: Props) {
  const [draft, setDraft] = useState(() => draftOf(server ?? found?.server));
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const input = inputOf(draft);
  const problem = attempted ? serverProblem(input, taken) : undefined;
  const problemIn = (field: string) => (problem?.field === field ? problem.message : undefined);
  const edit = (patch: Partial<McpDraft>) => setDraft({ ...draft, ...patch });
  const editValue = (key: string, patch: Partial<McpValueDraft>) =>
    edit({ values: draft.values.map((value) => (value.key === key ? { ...value, ...patch } : value)) });
  const title = server ? "Edit MCP server" : "Add MCP server";
  const http = draft.type === "http";
  const noun = http ? "header" : "variable";
  const { project, client } = draft;
  const text = { type: "text", autoComplete: "off", spellCheck: false };
  async function submit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    if (saving || serverProblem(input, taken)) return;
    setSaving(true);
    setFailure("");
    try {
      await save(input);
      close();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
      setSaving(false);
    }
  }
  return (
    <Modal label={title} className="wc-confirm pj-action mcp-dialog" dismissable={false} close={close}>
      <form onSubmit={submit} noValidate>
        <div className="wc-confirm-copy">
          <h2>{title}</h2>
          <p>
            {http
              ? "Codex and Claude Code connect to this address and offer its tools to the agent."
              : "Codex and Claude Code run this command on your computer, outside their sandbox, and offer its tools to the agent."}
          </p>
        </div>
        <div className="pj-picker-body">
          <Field label="Name" problem={problemIn("name")}>
            <input
              {...text}
              data-initial-focus
              placeholder="notes"
              maxLength={100}
              aria-invalid={problem?.field === "name"}
              value={draft.name}
              onChange={(e) => edit({ name: e.target.value })}
            />
          </Field>
          {!server && !found && (
            <div className="pj-picker-kinds" role="group" aria-label="Server type">
              {(["stdio", "http"] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  aria-pressed={draft.type === type}
                  onClick={() => edit({ type })}
                >
                  {types[type]}
                </button>
              ))}
            </div>
          )}
          {http ? (
            <Field label="URL" problem={problemIn("url")}>
              <input
                {...text}
                inputMode="url"
                className="pj-command"
                placeholder="https://"
                aria-invalid={problem?.field === "url"}
                value={draft.url}
                onChange={(e) => edit({ url: e.target.value })}
              />
            </Field>
          ) : (
            <>
              <Field label="Command" problem={problemIn("command")}>
                <input
                  {...text}
                  className="pj-command"
                  placeholder="npx"
                  aria-invalid={problem?.field === "command"}
                  value={draft.command}
                  onChange={(e) => edit({ command: e.target.value })}
                />
              </Field>
              <Field label="Arguments, one per line" problem={problemIn("args")}>
                <textarea
                  className="pref-prose pj-command"
                  rows={3}
                  spellCheck={false}
                  value={draft.args}
                  onChange={(e) => edit({ args: e.target.value })}
                />
              </Field>
            </>
          )}
          <div
            className="mcp-values"
            role="group"
            aria-label={http ? "Headers" : "Environment variables"}
          >
            <div>
              <span className="pj-picker-label">{http ? "Headers" : "Environment variables"}</span>
              <button
                type="button"
                className="pref-action"
                onClick={() => edit({ values: [...draft.values, newValue()] })}
              >
                <Plus />
                Add {noun}
              </button>
            </div>
            {draft.values.map((value, index) => {
              const kept = value.saved !== undefined && !value.value;
              const wrong = problem?.field === "value" && problem.index === index;
              return (
                <div key={value.key} className="mcp-value">
                  <input
                    {...text}
                    aria-label={`Name of ${noun} ${index + 1}`}
                    placeholder={http ? "Authorization" : "API_KEY"}
                    aria-invalid={wrong}
                    value={value.name}
                    onChange={(e) => editValue(value.key, { name: e.target.value })}
                  />
                  <input
                    {...text}
                    type={value.sensitive ? "password" : "text"}
                    // Browsers offer saved logins for "off", but not for a new password.
                    autoComplete={value.sensitive ? "new-password" : "off"}
                    aria-label={`Value of ${noun} ${index + 1}`}
                    placeholder={
                      kept ? "Saved. Type to replace it." : found ? "Enter this value again" : "Value"
                    }
                    aria-invalid={wrong}
                    value={value.value}
                    onChange={(e) => editValue(value.key, { value: e.target.value })}
                  />
                  <label data-tip="Kept in the credential store and never shown again">
                    <input
                      type="checkbox"
                      checked={value.sensitive}
                      // A saved secret becomes plain text only once its value is typed again.
                      disabled={kept}
                      onChange={(e) => editValue(value.key, { sensitive: e.target.checked })}
                    />
                    Secret
                  </label>
                  <button
                    type="button"
                    data-tip
                    aria-label={`Remove ${noun} ${index + 1}`}
                    onClick={() => edit({ values: draft.values.filter(({ key }) => key !== value.key) })}
                  >
                    <X />
                  </button>
                  {wrong && <p role="alert">{problem.message}</p>}
                </div>
              );
            })}
            <small>
              Write <code>{"${NAME}"}</code> to use a variable of the environment W Code Bun runs in, or
              a 1Password reference like <code>op://vault/item/field</code>.
            </small>
          </div>
          {http && (
            <div className="pj-picker-field">
              <span className="pj-picker-label">Client registration</span>
              <Choice
                title="Client registration"
                value={client ? "manual" : "automatic"}
                options={{ automatic: "Automatic", manual: "Manual" }}
                select={(value) => edit({ client: value === "manual" ? newClient() : undefined })}
              />
              <small className="mcp-hint">
                {client
                  ? "Use a client you registered with the provider, for servers such as Google's that don't let W Code Bun register one. Its redirect address is http://127.0.0.1 with any port and the path /callback."
                  : "If the server wants a sign-in, W Code Bun registers a client itself."}
              </small>
            </div>
          )}
          {http && client && (
            <>
              <Field label="Client ID" problem={problemIn("client")}>
                <input
                  {...text}
                  aria-invalid={problem?.field === "client"}
                  value={client.id}
                  onChange={(e) => edit({ client: { ...client, id: e.target.value } })}
                />
              </Field>
              <Field label="Client secret" problem={problemIn("secret")}>
                <input
                  {...text}
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    client.secret.saved ? "Saved. Type to replace it." : "Only if the client has one"
                  }
                  aria-invalid={problem?.field === "secret"}
                  value={client.secret.value}
                  onChange={(e) =>
                    edit({ client: { ...client, secret: { ...client.secret, value: e.target.value } } })
                  }
                />
              </Field>
              <Field label="Provider, if not the server's own address" problem={problemIn("issuer")}>
                <input
                  {...text}
                  inputMode="url"
                  className="pj-command"
                  placeholder="https://"
                  aria-invalid={problem?.field === "issuer"}
                  value={client.issuer}
                  onChange={(e) => edit({ client: { ...client, issuer: e.target.value } })}
                />
              </Field>
            </>
          )}
          {!!found?.dropped.length && (
            <small className="mcp-hint">
              W Code Bun doesn't take these settings along: {found.dropped.join(", ")}.
            </small>
          )}
          <div className="pj-picker-field">
            <span className="pj-picker-label">Available in</span>
            <Choice
              title="Available in"
              value={project ?? ""}
              options={{
                "": "All projects",
                ...Object.fromEntries(projects.map((item) => [item.id, item.name])),
                ...(project !== undefined && !projects.some((item) => item.id === project)
                  ? { [project]: project + " (not in your list)" }
                  : {}),
              }}
              select={(value) => edit({ project: value || undefined })}
            />
          </div>
          {failure && <p role="alert">{failure}</p>}
        </div>
        <div className="wc-confirm-actions" aria-busy={saving}>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="wc-primary" aria-disabled={saving}>
            {server ? "Save server" : "Add server"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
