import { useState, type FormEvent, type ReactNode } from "react";
import { Plus, TriangleAlert, X } from "lucide-react";
import {
  accountProblem,
  firstAccount,
  takesArgs,
  type Account,
  type AccountInput,
} from "../../../packages/agents/accounts";
import { providerIds, providerInfo, type Provider } from "../../../packages/agents/providers";
import { draftValues, inputValues, newValue, type McpValueDraft } from "../../../packages/mcp";
import { Modal } from "../ui/dialogs";
import { Choice } from "./Controls";
import "./mcp.css";

const addable = providerIds.filter((id) => providerInfo[id].homeVariable || providerInfo[id].custom);

type FieldProps = { label: string; note?: ReactNode; problem?: string; children: ReactNode };
function Field({ label, note, problem, children }: FieldProps) {
  return (
    <div>
      <label className="pj-picker-field">
        <span className="pj-picker-label">{label}</span>
        {children}
      </label>
      {note && <small className="account-note">{note}</small>}
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}

type Props = {
  /** The account to edit, or undefined for a new one. */
  account?: Account;
  others: readonly Account[];
  save: (account: AccountInput) => Promise<void>;
  close: () => void;
};
export function AccountDialog({ account, others, save, close }: Props) {
  const [draft, setDraft] = useState(() => {
    const { args, env, ...rest } = account ?? { ...firstAccount(addable[0]), enabled: true };
    return { ...rest, args: args.join("\n"), values: draftValues(env) };
  });
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const { provider } = draft;
  const { name: providerName, homeVariable, custom } = providerInfo[provider];
  const input: AccountInput = {
    id: account?.id,
    provider,
    name: draft.name.trim(),
    enabled: draft.enabled,
    binary: draft.binary.trim(),
    args: takesArgs(provider) ? draft.args.split("\n").filter((arg) => arg.trim()) : [],
    env: inputValues(draft.values),
    home: draft.home.trim(),
    registry: account?.registry,
  };
  const problem = attempted ? accountProblem(input, others) : undefined;
  const problemIn = (field: string) => (problem?.field === field ? problem.message : undefined);
  const edit = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  const editValue = (key: string, patch: Partial<McpValueDraft>) =>
    edit({ values: draft.values.map((value) => (value.key === key ? { ...value, ...patch } : value)) });
  const first = account?.id === provider;
  const noun = custom ? "agent" : "account";
  const title = account ? `Edit ${account.name || providerName}` : `Add ${noun}`;
  const text = { type: "text", autoComplete: "off", spellCheck: false };
  async function submit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    if (saving || accountProblem(input, others)) return;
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
            {account
              ? "Changes apply from the next message on. A running turn keeps what it started with."
              : custom
                ? "Any agent that speaks the Agent Client Protocol works. Install it and sign in to it first."
                : "Threads stay with the account they started on until you pick another one."}
          </p>
        </div>
        <div className="pj-picker-body">
          {!account && (
            <div className="pj-picker-field">
              <span className="pj-picker-label">Provider</span>
              <Choice
                title="Provider"
                value={provider}
                options={Object.fromEntries(addable.map((id) => [id, providerInfo[id].name]))}
                select={(value) => edit({ provider: value as Provider })}
              />
            </div>
          )}
          <Field label="Name" problem={problemIn("name")}>
            <input
              {...text}
              data-initial-focus
              placeholder={first ? providerName : custom ? "OpenCode" : providerName + " work"}
              maxLength={60}
              aria-invalid={problem?.field === "name"}
              value={draft.name}
              onChange={(e) => edit({ name: e.target.value })}
            />
          </Field>
          <Field
            label="Program"
            problem={problemIn("binary")}
            note={
              account?.registry && !draft.binary.trim()
                ? "W Code Bun installed it from the ACP Registry. Name another program to use that one instead, with the arguments it needs."
                : custom
                  ? "The agent decides what it asks you about, in Supervised too. W Code Bun can't hold it to a permission mode, so only add one you trust."
                  : draft.binary.trim() &&
                    `W Code Bun can't check this program. Permission modes only hold if it is a real ${providerName} CLI.`
            }
          >
            <input
              {...text}
              className="pj-command"
              placeholder={
                account?.registry
                  ? "The installed one"
                  : custom
                    ? "opencode"
                    : `Finds ${providerName} on this computer`
              }
              aria-invalid={problem?.field === "binary"}
              value={draft.binary}
              onChange={(e) => edit({ binary: e.target.value })}
            />
          </Field>
          {homeVariable && (
            <Field
              label={`Folder for sign-in and settings (${homeVariable})`}
              problem={problemIn("home")}
              note={
                first
                  ? undefined
                  : "Leave it empty and W Code Bun keeps this account in a folder of its own."
              }
            >
              <input
                {...text}
                className="pj-command"
                placeholder={first ? "Default folder" : "Own folder"}
                aria-invalid={problem?.field === "home"}
                value={draft.home}
                onChange={(e) => edit({ home: e.target.value })}
              />
            </Field>
          )}
          {takesArgs(provider) && (
            <Field
              label="Launch arguments, one per line"
              problem={problemIn("args")}
              note={
                account?.registry && !draft.binary.trim()
                  ? "Added to the ones the ACP Registry names."
                  : custom
                    ? "What makes the program speak ACP, as its documentation says."
                    : "Added to every thread of this account. Arguments that could loosen a permission mode are refused."
              }
            >
              <textarea
                className="pref-prose pj-command"
                rows={2}
                spellCheck={false}
                placeholder={custom && !account?.registry ? "acp" : undefined}
                aria-invalid={problem?.field === "args"}
                value={draft.args}
                onChange={(e) => edit({ args: e.target.value })}
              />
            </Field>
          )}
          <div className="mcp-values" role="group" aria-label="Environment variables">
            <div>
              <span className="pj-picker-label">Environment variables</span>
              <button
                type="button"
                className="pref-action"
                onClick={() => edit({ values: [...draft.values, newValue()] })}
              >
                <Plus />
                Add variable
              </button>
            </div>
            {draft.values.map((value, index) => {
              const kept = value.saved !== undefined && !value.value;
              const wrong = problem?.field === "value" && problem.index === index;
              return (
                <div key={value.key} className="mcp-value">
                  <input
                    {...text}
                    aria-label={`Name of variable ${index + 1}`}
                    placeholder="API_KEY"
                    aria-invalid={wrong}
                    value={value.name}
                    onChange={(e) => editValue(value.key, { name: e.target.value })}
                  />
                  <input
                    {...text}
                    type={value.sensitive ? "password" : "text"}
                    // Browsers offer saved logins for "off", but not for a new password.
                    autoComplete={value.sensitive ? "new-password" : "off"}
                    aria-label={`Value of variable ${index + 1}`}
                    placeholder={kept ? "Saved. Type to replace it." : "Value"}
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
                    aria-label={`Remove variable ${index + 1}`}
                    onClick={() => edit({ values: draft.values.filter(({ key }) => key !== value.key) })}
                  >
                    <X />
                  </button>
                  {wrong && <p role="alert">{problem.message}</p>}
                </div>
              );
            })}
            {draft.values.length > 0 && (
              <p className="account-warning" role="note">
                <TriangleAlert />
                <span>
                  The agent and every command it runs can read these, secret ones included. Variables
                  known to loosen a permission mode are refused, but a CLI can have others. Only add what
                  you know.
                </span>
              </p>
            )}
          </div>
          {failure && <p role="alert">{failure}</p>}
        </div>
        <div className="wc-confirm-actions" aria-busy={saving}>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="wc-primary" aria-disabled={saving}>
            {(account ? "Save " : "Add ") + noun}
          </button>
        </div>
      </form>
    </Modal>
  );
}
