// Follows W Code desktop's threadGitViewPane.ts and threadGitSettings.ts.
import { useEffect, useRef, useState } from "react";
import {
  ArrowUpFromLine,
  Check,
  ChevronDown,
  GitCompare,
  GitPullRequest,
  Info,
  LoaderCircle,
  Settings,
  Sparkles,
} from "lucide-react";
import type { CommitOptions, Repo, Thread } from "../../../packages/protocol";
import type { PullLink } from "../../../packages/pulls/model";
import { ActionMenu, Popover } from "../ui/popover";
import { useWorkspace } from "../app/workspace";

const checks = [
  [
    "Git",
    [
      [
        "signOff",
        "Sign off commit",
        "Adds a Signed-off-by line with your Git committer name and email to the commit message.",
      ],
    ],
  ],
  [
    "Commit Checks",
    [
      [
        "whitespace",
        "Check whitespace and conflict markers",
        "Blocks the commit if Git finds new whitespace errors or merge conflict markers in staged changes.",
      ],
      [
        "todos",
        "Check new TODOs and FIXMEs",
        "Blocks the commit if an added line contains TODO or FIXME. Existing lines are ignored.",
      ],
    ],
  ],
] as const;

function CommitSettings({
  anchor,
  options,
  change,
  close,
}: {
  anchor: HTMLElement;
  options: CommitOptions;
  change: (patch: CommitOptions) => void;
  close: () => void;
}) {
  return (
    <Popover
      anchor={anchor}
      side="top"
      align="end"
      label="Commit Settings"
      className="changes-settings"
      onClose={close}
    >
      {checks.map(([title, items]) => (
        <fieldset key={title}>
          <legend>{title}</legend>
          {title === "Git" && (
            <label className="changes-author">
              Author
              <input
                type="text"
                placeholder="Name <email> or Git default"
                value={options.author ?? ""}
                onChange={(e) => change({ author: e.target.value })}
                onKeyDown={(e) => e.key === "Enter" && close()}
              />
            </label>
          )}
          {items.map(([id, label, help]) => (
            <div className="changes-option row" key={id}>
              <label className="row fill">
                <input
                  type="checkbox"
                  className="wc-check"
                  checked={!!options[id]}
                  onChange={(e) => change({ [id]: e.target.checked })}
                />
                {label}
              </label>
              <button type="button" aria-label={"About " + label} data-tip={help}>
                <Info />
              </button>
            </div>
          ))}
        </fieldset>
      ))}
    </Popover>
  );
}

const drafts = new Map<string, { message: string; options: CommitOptions }>();
export type CommitRequest = { message: string; options: CommitOptions; push: boolean };

type Props = {
  thread: Thread;
  branch: string;
  checkout: NonNullable<Repo["checkout"]>;
  visible: boolean;
  busy: boolean;
  /** Resolves to whether the commit was made. */
  commit: (request: CommitRequest) => Promise<boolean>;
  review: () => void;
  /** The open pull request of this branch. */
  pull?: PullLink;
  openPull: () => void;
  error: (error: unknown) => void;
};
export function CommitComposer(props: Props) {
  const { thread, branch, checkout, visible, busy, pull, error } = props;
  const ws = useWorkspace();
  const key = JSON.stringify([ws.root, branch]);
  const draft = drafts.get(key) ?? { message: "", options: {} };
  const [, redraw] = useState(0);
  const [popup, show] = useState<{ kind: "menu" | "settings"; anchor: HTMLElement } | null>(null);
  const [writing, write] = useState(false);
  const [note, tell] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const stopped = useRef(false);
  const { message, options } = draft;
  const attached = branch !== "(detached)";
  const blocked = busy || !!checkout.readOnly;
  const canCommit = !blocked && !!checkout.staged.length && !!message.trim();

  function save(at: string, patch: Partial<typeof draft>) {
    drafts.set(at, { ...(drafts.get(at) ?? draft), ...patch });
    redraw((n) => n + 1);
  }
  async function generate() {
    write(true);
    tell("");
    try {
      const { id, provider, account } = thread;
      const { message, skipped } = await ws.call("generateCommitMessage", id, provider, account);
      // Whatever was typed meanwhile stays.
      if (stopped.current || drafts.get(key)?.message.trim()) return;
      save(key, { message });
      if (skipped.length) tell("Not sent, because the name suggests secrets: " + skipped.join(", "));
    } catch (e) {
      if (!stopped.current) tell(e instanceof Error ? e.message : String(e));
    } finally {
      stopped.current = false;
      write(false);
    }
  }
  function stop() {
    stopped.current = true;
    ws.call("cancelCommitMessage", thread.id).catch(error);
  }
  async function commit(push = false) {
    if (!canCommit) return;
    // A message for changes that are being committed would arrive too late.
    if (writing) stop();
    if (await props.commit({ message, options, push }))
      save(key, { message: "", options: { ...options, author: "" } });
  }
  function toggle(kind: "menu" | "settings", anchor: HTMLElement) {
    show(popup?.kind === kind ? null : { kind, anchor });
  }
  useEffect(() => {
    if (!visible) show(null);
  }, [visible]);
  useEffect(() => {
    const field = input.current!;
    field.style.height = "auto";
    field.style.height = field.scrollHeight + 2 + "px";
  }, [message, visible]);

  return (
    <div className="changes-commit">
      <textarea
        ref={input}
        aria-label="Commit Message"
        disabled={busy}
        placeholder={writing ? "Writing a message…" : "Commit message (Ctrl+Enter)"}
        value={message}
        onChange={(e) => {
          tell("");
          save(key, { message: e.target.value });
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void commit();
          }
        }}
      />
      {note && (
        <p className="muted" role="status">
          {note}
        </p>
      )}
      <div className="changes-buttons row">
        <div className="changes-submit row">
          <button
            disabled={!canCommit}
            data-tip={
              checkout.staged.length ? "Commit Staged Changes" : "Check the files to commit first."
            }
            onClick={() => void commit()}
          >
            <Check />
            Commit
          </button>
          <button
            data-tip
            aria-label="Commit Actions"
            aria-haspopup="menu"
            aria-expanded={popup?.kind === "menu"}
            disabled={busy}
            onClick={(e) => toggle("menu", e.currentTarget)}
          >
            <ChevronDown />
          </button>
        </div>
        <button
          className="changes-pull"
          aria-label={pull ? "Open Pull Request #" + pull.number : "Create Pull Request"}
          data-tip={pull ? pull.title : attached ? true : "Switch to a branch first."}
          disabled={!pull && (blocked || !attached || !checkout.head)}
          onClick={props.openPull}
        >
          <GitPullRequest />
          <span>{pull ? "PR #" + pull.number : "Create PR"}</span>
        </button>
        <span className="fill" />
        <button
          className="changes-icon"
          data-tip
          aria-label={writing ? "Stop generating" : "Generate commit message"}
          disabled={
            !writing &&
            (blocked || !(checkout.staged.length + checkout.unstaged.length) || !!message.trim())
          }
          onClick={writing ? stop : generate}
        >
          {writing ? <LoaderCircle className="spin" /> : <Sparkles />}
        </button>
        <button
          className="changes-icon"
          data-tip
          aria-label="Commit Settings"
          aria-haspopup="dialog"
          aria-expanded={popup?.kind === "settings"}
          data-configured={Object.values(options).some(Boolean) || undefined}
          disabled={busy}
          onClick={(e) => toggle("settings", e.currentTarget)}
        >
          <Settings />
        </button>
      </div>
      {popup?.kind === "menu" && (
        <ActionMenu
          label="Commit Actions"
          anchor={popup.anchor}
          side="top"
          onClose={() => show(null)}
          items={[
            { label: "Commit", icon: <Check />, disabled: !canCommit, action: () => void commit() },
            {
              label: "Commit & Push",
              icon: <ArrowUpFromLine />,
              disabled: !canCommit || !attached,
              action: () => void commit(true),
            },
            {
              label: "Review Staged Changes",
              icon: <GitCompare />,
              separatorBefore: true,
              disabled: !checkout.staged.length,
              action: props.review,
            },
          ]}
        />
      )}
      {popup?.kind === "settings" && (
        <CommitSettings
          anchor={popup.anchor}
          options={options}
          change={(patch) => save(key, { options: { ...options, ...patch } })}
          close={() => show(null)}
        />
      )}
    </div>
  );
}
