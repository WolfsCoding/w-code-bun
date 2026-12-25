// Follows W Code desktop's threadGitViewPane.ts and threadGitSettings.ts.
import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  CloudUpload,
  GitBranchPlus,
  GitCompare,
  GitPullRequest,
  Info,
  LoaderCircle,
  Settings,
  Sparkles,
} from "lucide-react";
import type { CommitOptions, Repo, Thread } from "../../../packages/protocol";
import type { PublishState } from "../../../packages/protocol/publish";
import type { PullLink } from "../../../packages/pulls/model";
import { ActionMenu, Popover } from "../ui/popover";
import { useWorkspace } from "../app/workspace";
import type { Next, Plan } from "./next";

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

type Draft = { message: string; options: CommitOptions };
const drafts = new Map<string, Draft>();
export const draftOf = (root: string, branch: string): Draft =>
  drafts.get(JSON.stringify([root, branch])) ?? { message: "", options: {} };
export function saveDraft(root: string, branch: string, patch: Partial<Draft>) {
  drafts.set(JSON.stringify([root, branch]), { ...draftOf(root, branch), ...patch });
}

function NextIcon({ next }: { next?: Next }) {
  if (next && "open" in next) return <CloudUpload />;
  if (next && "update" in next) return <ArrowDownToLine />;
  if (!next || !("plan" in next) || next.plan.commit) return <Check />;
  return next.plan.push ? <ArrowUpFromLine /> : <GitPullRequest />;
}

type Props = {
  thread: Thread;
  branch: string;
  checkout: NonNullable<Repo["checkout"]>;
  visible: boolean;
  busy: boolean;
  /** Undefined until it was read. */
  target?: PublishState;
  /** What the main button does. */
  next?: Next;
  start: (plan: Plan, newBranch?: boolean) => void;
  update: () => void;
  publish: () => void;
  review: () => void;
  /** The open pull request of this branch. */
  pull?: PullLink;
  openPull: () => void;
  error: (error: unknown) => void;
};
export function CommitComposer(props: Props) {
  const { thread, branch, checkout, visible, busy, target, next, pull, error } = props;
  const ws = useWorkspace();
  const { message, options } = draftOf(ws.root, branch);
  const [, redraw] = useState(0);
  const [popup, show] = useState<{ kind: "menu" | "settings"; anchor: HTMLElement } | null>(null);
  const [writing, write] = useState(false);
  const [note, tell] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const stopped = useRef(false);
  const attached = branch !== "(detached)";
  const blocked = busy || !!checkout.readOnly;
  const checked = checkout.staged.length;
  const canCommit = !blocked && checked + checkout.unstaged.length > 0;
  const onMain = !!target?.main && branch === target.main;

  function save(patch: Partial<Draft>) {
    saveDraft(ws.root, branch, patch);
    redraw((n) => n + 1);
  }
  async function generate() {
    write(true);
    tell("");
    try {
      const { id, provider, account } = thread;
      const { message, skipped } = await ws.call("generateCommitMessage", id, provider, account);
      // Whatever was typed meanwhile stays.
      if (stopped.current || draftOf(ws.root, branch).message.trim()) return;
      save({ message });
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
  function start(plan: Plan, newBranch?: boolean) {
    // A message for changes that are being committed would arrive too late.
    if (writing) stop();
    tell("");
    props.start(plan, newBranch);
  }
  function goOn() {
    if (!next || "hint" in next) return;
    if ("open" in next) props.publish();
    else if ("update" in next) props.update();
    else start(next.plan);
  }
  function tip() {
    if (!next) return true;
    if ("hint" in next) return next.hint;
    if (!("plan" in next) || !next.plan.commit) return true;
    const files = checked || checkout.unstaged.length;
    const which = checked
      ? `Commits the ${files === 1 ? "checked file" : files + " checked files"}.`
      : `No file is checked, so ${files === 1 ? "the changed file goes" : `all ${files} changed files go`} in.`;
    return message.trim() ? which : which + " The message is written for you.";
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
        placeholder={
          writing ? "Writing a message…" : "Commit message (Ctrl+Enter). Leave empty to have it written."
        }
        value={message}
        onChange={(e) => {
          tell("");
          save({ message: e.target.value });
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (canCommit && message.trim()) start({ commit: true });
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
            className="clip"
            disabled={blocked || !next || "hint" in next}
            data-tip={tip()}
            onClick={goOn}
          >
            <NextIcon next={next} />
            {next?.label ?? "Commit"}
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
          className={pull ? "changes-pull" : "changes-icon"}
          aria-label={pull ? "Open Pull Request #" + pull.number : "Create Pull Request"}
          data-tip={pull ? pull.title : attached ? true : "Switch to a branch first."}
          disabled={!pull && (blocked || !attached || !checkout.head)}
          onClick={props.openPull}
        >
          <GitPullRequest />
          {pull && <span>PR #{pull.number}</span>}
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
            {
              label: "Commit",
              icon: <Check />,
              disabled: !canCommit,
              action: () => start({ commit: true }),
            },
            {
              label: "Commit & Push",
              icon: <ArrowUpFromLine />,
              disabled: !canCommit || !attached || !target?.origin,
              action: () => start({ commit: true, push: true }),
            },
            {
              label: "Commit on New Branch",
              icon: <GitBranchPlus />,
              disabled: !canCommit,
              action: () => start({ commit: true }, true),
            },
            ...(onMain && target.pulls
              ? [
                  {
                    label: "New Branch, Push & PR",
                    icon: <GitPullRequest />,
                    disabled: !canCommit,
                    action: () => start({ commit: true, push: true, pull: true }, true),
                  },
                ]
              : []),
            ...(target && !target.origin
              ? [
                  {
                    label: "Publish Repository…",
                    icon: <CloudUpload />,
                    disabled: blocked || !checkout.head || !attached,
                    action: props.publish,
                  },
                ]
              : []),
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
          change={(patch) => save({ options: { ...options, ...patch } })}
          close={() => show(null)}
        />
      )}
    </div>
  );
}
