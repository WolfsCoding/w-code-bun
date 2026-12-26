// Follows T3 Code's McpServerDialog.
import { useState, type FormEvent, type ReactNode } from "react";
import { Plus, X } from "@w-code/icons";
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
} from "@w-code/mcp";
import { rich, t } from "../i18n";
import type { Project } from "@w-code/contracts";
import { Checkbox } from "../ui/Checkbox";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Segments } from "../ui/Segments";
import { TextField } from "../ui/TextField";
import { ArgumentRows } from "./ArgumentRows";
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
  const problemIn = (field: string) => (problem?.field === field ? t(problem.message) : undefined);
  const edit = (patch: Partial<McpDraft>) => setDraft({ ...draft, ...patch });
  const editValue = (key: string, patch: Partial<McpValueDraft>) =>
    edit({ values: draft.values.map((value) => (value.key === key ? { ...value, ...patch } : value)) });
  const title = server ? t("Edit MCP server") : t("Add MCP server");
  const http = draft.type === "http";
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
      setFailure(error instanceof Error ? t(error.message) : String(error));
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
              ? t("Codex and Claude Code connect to this address and offer its tools to the agent.")
              : t(
                  "Codex and Claude Code run this command on your computer, outside their sandbox, and offer its tools to the agent.",
                )}
          </p>
        </div>
        <div className="pj-picker-body">
          <Field label={t("Name")} problem={problemIn("name")}>
            <TextField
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
            <Segments
              fill
              label={t("Server type")}
              value={draft.type}
              options={(["stdio", "http"] as const).map((type) => [type, t(types[type])])}
              onChange={(type) => edit({ type })}
            />
          )}
          {http ? (
            <Field label={t("URL")} problem={problemIn("url")}>
              <TextField
                {...text}
                inputMode="url"
                code
                placeholder="https://"
                aria-invalid={problem?.field === "url"}
                value={draft.url}
                onChange={(e) => edit({ url: e.target.value })}
              />
            </Field>
          ) : (
            <>
              <Field label={t("Command")} problem={problemIn("command")}>
                <TextField
                  {...text}
                  code
                  placeholder="npx"
                  aria-invalid={problem?.field === "command"}
                  value={draft.command}
                  onChange={(e) => edit({ command: e.target.value })}
                />
              </Field>
              <div className="mcp-values" role="group" aria-label={t("Arguments")}>
                <div>
                  <span className="pj-picker-label">{t("Arguments")}</span>
                  <button
                    type="button"
                    className="pref-action"
                    onClick={() => edit({ args: [...draft.args, ""] })}
                  >
                    <Plus />
                    {t("Add argument")}
                  </button>
                </div>
                <ArgumentRows
                  rows={draft.args}
                  placeholder="notes-mcp"
                  change={(args) => edit({ args })}
                />
                {problem?.field === "args" && <p role="alert">{t(problem.message)}</p>}
                <small>
                  {t("One per row, in order. Each is passed exactly as written, so leave out quotes.")}
                </small>
              </div>
            </>
          )}
          <div
            className="mcp-values"
            role="group"
            aria-label={http ? t("Headers") : t("Environment variables")}
          >
            <div>
              <span className="pj-picker-label">{http ? t("Headers") : t("Environment variables")}</span>
              <button
                type="button"
                className="pref-action"
                onClick={() => edit({ values: [...draft.values, newValue()] })}
              >
                <Plus />
                {http ? t("Add header") : t("Add variable")}
              </button>
            </div>
            {draft.values.map((value, index) => {
              const kept = value.saved !== undefined && !value.value;
              const wrong = problem?.field === "value" && problem.index === index;
              const at = { n: index + 1 };
              return (
                <div key={value.key} className="mcp-value">
                  <TextField
                    {...text}
                    aria-label={http ? t("Name of header {n}", at) : t("Name of variable {n}", at)}
                    placeholder={http ? "Authorization" : "API_KEY"}
                    aria-invalid={wrong}
                    value={value.name}
                    onChange={(e) => editValue(value.key, { name: e.target.value })}
                  />
                  <TextField
                    {...text}
                    type={value.sensitive ? "password" : "text"}
                    // Browsers offer saved logins for "off", but not for a new password.
                    autoComplete={value.sensitive ? "new-password" : "off"}
                    aria-label={http ? t("Value of header {n}", at) : t("Value of variable {n}", at)}
                    placeholder={
                      kept
                        ? t("Saved. Type to replace it.")
                        : found
                          ? t("Enter this value again")
                          : t("Value")
                    }
                    aria-invalid={wrong}
                    value={value.value}
                    onChange={(e) => editValue(value.key, { value: e.target.value })}
                  />
                  <label data-tip={t("Kept in the credential store and never shown again")}>
                    <Checkbox
                      checked={value.sensitive}
                      // A saved secret becomes plain text only once its value is typed again.
                      disabled={kept}
                      onChange={(e) => editValue(value.key, { sensitive: e.target.checked })}
                    />
                    {t("Secret")}
                  </label>
                  <button
                    type="button"
                    data-tip
                    aria-label={http ? t("Remove header {n}", at) : t("Remove variable {n}", at)}
                    onClick={() => edit({ values: draft.values.filter(({ key }) => key !== value.key) })}
                  >
                    <X />
                  </button>
                  {wrong && <p role="alert">{t(problem.message)}</p>}
                </div>
              );
            })}
            <small>
              {rich(
                "Write {code} to use a variable of the environment W Code Bun runs in, or a 1Password reference like {reference}.",
                { code: <code>{"${NAME}"}</code>, reference: <code>op://vault/item/field</code> },
              )}
            </small>
          </div>
          {http && (
            <div className="pj-picker-field">
              <span className="pj-picker-label">{t("Client registration")}</span>
              <Choice
                title={t("Client registration")}
                value={client ? "manual" : "automatic"}
                options={{ automatic: t("Automatic"), manual: t("Manual") }}
                select={(value) => edit({ client: value === "manual" ? newClient() : undefined })}
              />
              <small className="mcp-hint">
                {client
                  ? t(
                      "Use a client you registered with the provider, for servers such as Google's that don't let W Code Bun register one. Its redirect address is http://127.0.0.1 with any port and the path /callback.",
                    )
                  : t("If the server wants a sign-in, W Code Bun registers a client itself.")}
              </small>
            </div>
          )}
          {http && client && (
            <>
              <Field label={t("Client ID")} problem={problemIn("client")}>
                <TextField
                  {...text}
                  aria-invalid={problem?.field === "client"}
                  value={client.id}
                  onChange={(e) => edit({ client: { ...client, id: e.target.value } })}
                />
              </Field>
              <Field label={t("Client secret")} problem={problemIn("secret")}>
                <TextField
                  {...text}
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    client.secret.saved
                      ? t("Saved. Type to replace it.")
                      : t("Only if the client has one")
                  }
                  aria-invalid={problem?.field === "secret"}
                  value={client.secret.value}
                  onChange={(e) =>
                    edit({ client: { ...client, secret: { ...client.secret, value: e.target.value } } })
                  }
                />
              </Field>
              <Field
                label={t("Provider, if not the server's own address")}
                problem={problemIn("issuer")}
              >
                <TextField
                  {...text}
                  inputMode="url"
                  code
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
              {t("W Code Bun doesn't take these settings along: {list}.", {
                list: found.dropped.join(", "),
              })}
            </small>
          )}
          <div className="pj-picker-field">
            <span className="pj-picker-label">{t("Available in")}</span>
            <Choice
              title={t("Available in")}
              value={project ?? ""}
              options={{
                "": t("All projects"),
                ...Object.fromEntries(projects.map((item) => [item.id, item.name])),
                ...(project !== undefined && !projects.some((item) => item.id === project)
                  ? { [project]: t("{project} (not in your list)", { project }) }
                  : {}),
              }}
              select={(value) => edit({ project: value || undefined })}
            />
          </div>
          {failure && <p role="alert">{failure}</p>}
        </div>
        <DialogActions busy={saving}>
          <DialogButton onClick={close}>{t("Cancel")}</DialogButton>
          <DialogButton type="submit" variant="primary" aria-disabled={saving}>
            {server ? t("Save server") : t("Add server")}
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}
