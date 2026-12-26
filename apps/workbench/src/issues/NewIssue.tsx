import { useRef, useState } from "react";
import { Plus, Tag } from "@w-code/icons";
import { issueScope, type IssueLink, type IssueScope } from "@w-code/issues/types";
import { useWorkspace } from "../app/workspace";
import { TextArea, TextField } from "../ui/TextField";
import { Candidates, Failure, Pop } from "./common";

export function NewIssue({
  scope,
  service,
  created,
}: {
  scope: IssueScope;
  service: string;
  created: (issue: IssueLink) => void;
}) {
  const ws = useWorkspace();
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [labels, setLabels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function create() {
    if (busy || !title.trim()) return;
    setBusy(true);
    setError("");
    try {
      const issue = await ws.call("createIssue", issueScope(scope), { title, body, labels });
      setTitle("");
      setBody("");
      setLabels([]);
      ref.current?.close();
      created(issue);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }
  return (
    <>
      <button className="is-tool" onClick={() => ref.current?.showModal()}>
        <Plus />
        New issue
      </button>
      <dialog
        ref={ref}
        aria-label="New issue"
        className="is-new popup"
        onClick={(e) => {
          if (e.target === ref.current) ref.current.close();
        }}
      >
        <div
          className="is-edit"
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.repeat) {
              e.preventDefault();
              void create();
            }
          }}
        >
          <strong>New issue</strong>
          <small className="clip">
            {service} · {scope.repository}
          </small>
          <TextField
            autoFocus
            aria-label="Title"
            placeholder="Title"
            maxLength={255}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <TextArea
            aria-label="Description"
            placeholder="Description"
            rows={8}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          {error && <Failure message={error} />}
          <div className="row">
            <Pop
              buttonClass="is-tool"
              label="Labels"
              trigger={
                <>
                  <Tag />
                  <span className="clip">{labels.join(", ") || "Labels"}</span>
                </>
              }
            >
              {() => (
                <Candidates
                  scope={scope}
                  kind="labels"
                  selected={labels}
                  onPick={(name) =>
                    setLabels(
                      labels.includes(name)
                        ? labels.filter((label) => label !== name)
                        : [...labels, name].slice(0, 20),
                    )
                  }
                />
              )}
            </Pop>
            <span className="fill" />
            <button onClick={() => ref.current?.close()}>Cancel</button>
            <button className="primary" disabled={busy || !title.trim()} onClick={() => void create()}>
              {busy ? "Creating…" : "Create issue"}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
