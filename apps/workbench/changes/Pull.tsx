import { useEffect, useRef, useState, type FormEvent } from "react";
import { GitPullRequest, LoaderCircle, Sparkles } from "lucide-react";
import type { Thread } from "../../../packages/protocol";
import { pullRef, type PullDraft, type PullLink } from "../../../packages/pulls/model";
import { Modal } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { useWorkspace } from "../app/workspace";

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Props = {
  thread: Thread;
  /** Changed files that are in no commit yet. */
  uncommitted: number;
  /** Remembers the pull request in the thread. */
  link: (pull: PullLink) => void;
  open: (pull: PullLink) => void;
  refresh: () => Promise<void>;
  close: () => void;
};
export function PullDialog({ thread, uncommitted, link, open, refresh, close }: Props) {
  const ws = useWorkspace();
  const [base, setBase] = useState<string>();
  const [found, setFound] = useState<PullDraft>();
  const [pull, setPull] = useState<PullLink>();
  // Text the user has not touched follows the commits, or what was generated for this base.
  const [edited, edit] = useState<{ title?: string; body?: string; branch?: string }>({});
  const [generated, setGenerated] = useState<{ base: string; title: string; body: string }>();
  const [writing, setWriting] = useState(false);
  const [note, tell] = useState("");
  const call = useRef(0);
  const [draft, setDraft] = useState(false);
  const [stacks, setStacks] = useState(true);
  const [stacked, setStacked] = useState("");
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);

  function finish(created: PullLink) {
    link(created);
    setPull(created);
  }
  useEffect(() => {
    let current = true;
    setProblem("");
    ws.call("pullDraft", base).then(
      (next) => {
        if (!current) return;
        setFound(next);
        if (next.existing) finish(next.existing);
      },
      (error) => current && setProblem(text(error)),
    );
    return () => {
      current = false;
    };
  }, [ws, base]);

  // A pull request needs a branch of its own, so work on the base branch gets a new one.
  const onBase = !!found && (!found.branch || found.branch === found.base);
  const branch = found ? (onBase ? (edited.branch ?? "") : found.branch) : "";
  const start = generated && generated.base === found?.base ? generated : found;
  const title = edited.title ?? start?.title ?? "";
  const body = edited.body ?? start?.body ?? "";
  const loading = !found || (!!base && found.base !== base);
  const ready = !loading && !saving && !!found.commits && !!title.trim() && !!branch.trim();
  const typed = !!edited.title?.trim() && !!edited.body?.trim();

  async function generate(base: string) {
    const id = ++call.current;
    setWriting(true);
    tell("");
    try {
      const { skipped, ...written } = await ws.call(
        "generatePullText",
        thread.id,
        thread.provider,
        base,
        thread.account,
      );
      if (id !== call.current) return;
      setGenerated({ base, ...written });
      // Whatever was typed stays.
      edit((now) => ({
        ...now,
        title: now.title?.trim() ? now.title : undefined,
        body: now.body?.trim() ? now.body : undefined,
      }));
      if (skipped.length) tell("Not sent, because the name suggests secrets: " + skipped.join(", "));
    } catch (error) {
      if (id === call.current) tell(text(error));
    } finally {
      if (id === call.current) setWriting(false);
    }
  }
  function stop() {
    call.current++;
    setWriting(false);
    void ws.call("cancelPullText", thread.id).catch(() => {});
  }
  function leave() {
    if (writing) stop();
    close();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    if (writing) stop();
    setSaving(true);
    setProblem("");
    try {
      const created = await ws.call("createPull", {
        head: found.head,
        branch: branch.trim(),
        base: found.base,
        title,
        body,
        draft,
      });
      // It is open either way, so a refused stack is no failure of the dialog.
      if (found.below && stacks)
        await ws.call("pullAction", pullRef(created), { kind: "stack" }).then(
          () => setStacked(`Stacked on #${found.below!.number}.`),
          (error) => setStacked("It is not in a stack: " + text(error)),
        );
      finish(created);
    } catch (error) {
      setProblem(text(error));
    } finally {
      setSaving(false);
      void refresh();
    }
  }
  if (pull)
    return (
      <Modal label="Pull request" className="wc-confirm" close={close}>
        <div className="wc-confirm-copy">
          <h2>{pull === found?.existing ? "This branch has a pull request" : "Pull request created"}</h2>
          <p>
            #{pull.number} {pull.title}
          </p>
          {stacked && <p role="status">{stacked}</p>}
        </div>
        <div className="wc-confirm-actions">
          <button onClick={close}>Close</button>
          <button
            className="wc-primary"
            data-initial-focus
            onClick={() => {
              close();
              open(pull);
            }}
          >
            Open pull request
          </button>
        </div>
      </Modal>
    );
  return (
    <Modal
      label="Create pull request"
      className="wc-confirm pj-action st-dialog changes-pull-dialog"
      dismissable={false}
      close={leave}
    >
      <form onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>Create pull request</h2>
          <p>
            {!found
              ? problem
                ? "Could not compare this branch."
                : "Comparing this branch with origin…"
              : found.commits
                ? `${plural(found.commits, "commit")} and ${plural(found.files, "changed file")} against ${found.base} in ${found.repository}. `
                : `No commits yet that ${found.base} does not have. Commit your changes first.`}
            {!!found?.commits && (
              <span className="changes-stat">
                <span>+{found.additions}</span> <span>−{found.deletions}</span>
              </span>
            )}
          </p>
        </div>
        <div className="pj-picker-body">
          {found && (
            <>
              <div className="st-pair">
                <label className="st-field">
                  <span className="pj-picker-label">{onBase ? "New branch" : "From"}</span>
                  <input
                    type="text"
                    readOnly={!onBase}
                    autoFocus={onBase}
                    spellCheck={false}
                    placeholder="feature/short-name"
                    value={branch}
                    onChange={(e) => edit({ ...edited, branch: e.target.value })}
                  />
                </label>
                <div className="st-field">
                  <span className="pj-picker-label">Into</span>
                  <Select
                    label="Base branch"
                    value={base ?? found.base}
                    options={found.bases.map((name) => [name, name] as const)}
                    onChange={(name) => {
                      if (writing) stop();
                      setBase(name);
                    }}
                  />
                </div>
              </div>
              <label className="st-field">
                <span className="pj-picker-label">Title</span>
                <input
                  type="text"
                  autoFocus={!onBase}
                  maxLength={256}
                  value={title}
                  onChange={(e) => edit({ ...edited, title: e.target.value })}
                />
              </label>
              <label className="st-field">
                <span className="pj-picker-label">Description</span>
                <textarea
                  rows={7}
                  maxLength={65536}
                  value={body}
                  onChange={(e) => edit({ ...edited, body: e.target.value })}
                />
              </label>
              <label className="changes-draft row">
                <input
                  type="checkbox"
                  className="wc-check"
                  checked={draft}
                  onChange={(e) => setDraft(e.target.checked)}
                />
                Create as draft
              </label>
              {found.below && (
                <label className="changes-draft row">
                  <input
                    type="checkbox"
                    className="wc-check"
                    checked={stacks}
                    onChange={(e) => setStacks(e.target.checked)}
                  />
                  <span>
                    Stack on #{found.below.number} {found.below.title}
                  </span>
                </label>
              )}
              {uncommitted > 0 && !!found.commits && (
                <p className="st-note">
                  {plural(uncommitted, "uncommitted file")} will not be part of it.
                </p>
              )}
            </>
          )}
          {note && (
            <p className="st-note" role="status">
              {note}
            </p>
          )}
          {problem && <p role="alert">{problem}</p>}
        </div>
        <div className="wc-confirm-actions" aria-busy={saving || loading}>
          <button
            type="button"
            className="changes-generate"
            data-tip={typed ? "Clear the title or the description first." : undefined}
            disabled={!writing && (loading || saving || !found.commits || typed)}
            onClick={writing ? stop : () => void generate(found!.base)}
          >
            {writing ? <LoaderCircle className="spin" /> : <Sparkles />}
            {writing ? "Stop generating" : "Generate text"}
          </button>
          <button type="button" onClick={leave}>
            Cancel
          </button>
          <button className="wc-primary" disabled={!ready}>
            <GitPullRequest />
            {saving ? "Creating…" : "Push & create"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
