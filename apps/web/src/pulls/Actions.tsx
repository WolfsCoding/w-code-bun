import { usePreferences } from "../settings/context";
import { useState } from "react";
import {
  Check,
  ChevronDown,
  CircleX,
  Ellipsis,
  GitMerge,
  GitMergeConflict,
  GitPullRequest,
  GitPullRequestDraft,
  Layers,
  Play,
  RefreshCw,
  Trash2,
  Undo2,
  UserPen,
  type Icon as IconType,
} from "@w-code/icons";
import {
  stackThrough,
  type MergeMethod,
  type UpdateMethod,
  type PullAction,
  type PullDetail,
  type PullStack,
} from "@w-code/pulls/model";
import { ConfirmDialog, type Confirmation } from "../ui/dialogs";
import { Menu } from "./Controls";
import { conflictTask } from "./findings";
import { useHandoff } from "./Handoff";
import { Refused, ReviewButton } from "./Review";
import { headsOf, listed } from "./Stack";

/** Sends a write and rejects with the reason when the service refuses it. */
export type Act = (action: PullAction) => Promise<void>;

const methodLabels: Record<MergeMethod, string> = {
  merge: "Create a merge commit",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};
type Immediate = "ready" | "draft" | "reopen" | "cancelAutoMerge" | "stack";
const updateLabels: Record<UpdateMethod, string> = {
  merge: "Merge the base branch in",
  rebase: "Rebase onto the base branch",
};

/** Merging and closing ask first. The other changes are easy to take back and happen at once. */
export function PullActions({ item, act }: { item: PullDetail; act: Act }) {
  const { merge, service, can, number, base, head } = item;
  const handoff = useHandoff();
  const [picked, pick] = useState<MergeMethod>();
  const [dialog, ask] = useState<Confirmation>();
  const [busy, setBusy] = useState<PullAction["kind"]>();
  const [refused, refuse] = useState("");
  const { pullRequestMergeMethod } = usePreferences();
  const preference =
    pullRequestMergeMethod === "last" ? localStorage.getItem("lastMergeMethod") : pullRequestMergeMethod;
  const method = merge.methods.find((name) => name === (picked ?? preference)) ?? merge.preferred;
  const offers = (kind: PullAction["kind"]) => can.includes(kind);
  async function run(kind: Immediate) {
    return perform({ kind });
  }
  async function perform(action: PullAction) {
    setBusy(action.kind);
    refuse("");
    try {
      await act(action);
    } catch (error) {
      refuse(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(undefined);
    }
  }
  function confirm(dialog: Confirmation) {
    refuse("");
    ask(dialog);
  }
  const { stack } = item;
  const landing = stack ? stackThrough(stack, number) : [];
  const askStack = (method: MergeMethod, stack: PullStack) =>
    confirm({
      title: `Merge ${landing.length === 1 ? "#" + number : landing.length + " pull requests"} into ${stack.base}?`,
      description: [
        listed(landing),
        `${methodLabels[method]}, from the top of this list down. ${service} checks the rules of each one, uses the merge queue where there is one, and rebases what is left of the stack.`,
        merge.blocked && `${service} may refuse this now. ${merge.blocked}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      confirmLabel: "Merge stack",
      onConfirm: () => act({ kind: "mergeStack", method, stack: stack.number, heads: headsOf(landing) }),
    });
  const askMerge = (method: MergeMethod) => {
    if (stack) return askStack(method, stack);
    confirm({
      title: merge.queue ? `Add #${number} to the merge queue?` : `Merge #${number}?`,
      description: [
        merge.queue
          ? `${service} merges ${head} into ${base} when it reaches the front of the queue.`
          : `${methodLabels[method]}: ${head} into ${base}.`,
        merge.blocked && `${service} may refuse this now. ${merge.blocked}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      confirmLabel: merge.queue ? "Add to queue" : "Merge",
      onConfirm: () => act({ kind: "merge", method, sha: item.sha }),
    });
  };
  const askAuto = (method: MergeMethod) =>
    confirm({
      title: `Turn on auto-merge for #${number}?`,
      description: `${stack ? `${listed(landing)}\n\n${service} merges these into ${stack.base}` : `${service} merges ${head} into ${base}`} by itself once every requirement is met${merge.queue ? "" : `, with "${methodLabels[method]}"`}.`,
      confirmLabel: "Turn on auto-merge",
      onConfirm: () => act({ kind: "autoMerge", method, sha: item.sha }),
    });
  const askClose = () =>
    confirm({
      title: `Close #${number}?`,
      description: item.closesForGood
        ? `It closes without merging. Its branch stays, but ${service} cannot reopen it.`
        : "It closes without merging. Its branch stays, and you can reopen it.",
      confirmLabel: "Close pull request",
      destructive: true,
      initialFocus: "cancel",
      onConfirm: () => act({ kind: "close" }),
    });
  const update = (method: UpdateMethod) => {
    const action = { kind: "update", method, sha: item.sha } as const;
    if (method === "merge") return perform(action);
    confirm({
      title: `Rebase ${head} onto ${base}?`,
      description: `${service} writes its commits again on top of ${base} and replaces the branch. Everyone who has the branch checked out has to fetch it again.`,
      confirmLabel: "Rebase branch",
      onConfirm: () => act(action),
    });
  };
  const askDelete = () =>
    confirm({
      title: `Delete the branch ${head}?`,
      description: `It is deleted on ${service}. Branches and worktrees on this computer stay.`,
      confirmLabel: "Delete branch",
      destructive: true,
      initialFocus: "cancel",
      onConfirm: () => act({ kind: "deleteBranch", branch: head, sha: item.sha }),
    });
  const askRevert = () =>
    confirm({
      title: `Revert #${number}?`,
      description: `${service} opens a new pull request that takes these changes back. Nothing changes in ${base} until that one is merged.`,
      confirmLabel: "Open revert",
      onConfirm: () => act({ kind: "revert" }),
    });
  const { waitingRuns = 0, behind, maintainerEdits } = item;
  const askApprove = () =>
    confirm({
      title: `Run ${waitingRuns === 1 ? "1 workflow" : waitingRuns + " workflows"} for #${number}?`,
      description: `They wait because this code comes from ${item.author}. They run it as it is in commit ${item.sha.slice(0, 7)}. Read the changes first, above all those to workflows and build scripts.`,
      confirmLabel: "Approve and run",
      onConfirm: () => act({ kind: "approveRuns", sha: item.sha }),
    });
  const button = (kind: Immediate, label: string, Icon?: IconType) => (
    <button className="pr-button" disabled={!!busy} onClick={() => run(kind)}>
      {Icon && <Icon />}
      {label}
    </button>
  );
  // With something in the way, waiting for it is the better offer where the repository has it.
  const now = offers("merge") || offers("mergeStack");
  const auto = offers("autoMerge") && (!!merge.blocked || !now);
  return (
    <>
      <div className="pr-actions" aria-busy={!!busy}>
        {method && (now || auto) && (
          <span className="pr-split">
            <button
              className="pr-button pr-primary"
              disabled={!!busy}
              onClick={() => (auto ? askAuto(method) : askMerge(method))}
            >
              <GitMerge />
              {auto
                ? "Auto-merge"
                : stack
                  ? `Merge stack (${landing.length})`
                  : merge.queue
                    ? "Merge when ready"
                    : methodLabels[method]}
            </button>
            <Menu title="Merge options" button={<ChevronDown />} className="pr-button pr-primary">
              {!merge.queue && <div className="pr-caption">Merge method</div>}
              {!merge.queue &&
                merge.methods.map((name) => (
                  <button
                    className="item"
                    key={name}
                    aria-pressed={name === method}
                    onClick={() => {
                      pick(name);
                      localStorage.setItem("lastMergeMethod", name);
                    }}
                  >
                    {methodLabels[name]}
                    <span className="fill" />
                    {name === method && <Check />}
                  </button>
                ))}
              {auto && now && (
                <button className="item" onClick={() => askMerge(method)}>
                  <GitMerge />
                  {stack ? "Merge stack now…" : merge.queue ? "Add to merge queue…" : "Merge now…"}
                </button>
              )}
              {!auto && offers("autoMerge") && (
                <button className="item" onClick={() => askAuto(method)}>
                  <GitMerge />
                  Turn on auto-merge…
                </button>
              )}
            </Menu>
          </span>
        )}
        {merge.waiting && (
          <span className="pr-signal pr-pending">
            <GitMerge />
            {merge.waiting === "queue" ? "In the merge queue" : "Auto-merge is on"}
          </span>
        )}
        {offers("cancelAutoMerge") &&
          button(
            "cancelAutoMerge",
            merge.waiting === "queue" ? "Leave the queue" : "Turn off auto-merge",
          )}
        {offers("ready") && button("ready", "Ready for review", GitPullRequest)}
        {offers("reopen") && button("reopen", "Reopen", GitPullRequest)}
        {offers("update") && (
          <span className="pr-split">
            <button
              className="pr-button"
              disabled={!!busy}
              data-tip={
                behind
                  ? `${behind} ${behind === 1 ? "commit" : "commits"} behind ${base}`
                  : `Behind ${base}`
              }
              onClick={() => update("merge")}
            >
              <RefreshCw className={busy === "update" ? "spin" : ""} />
              Update branch
            </button>
            <Menu title="Update options" button={<ChevronDown />} className="pr-button">
              {(["merge", "rebase"] as const).map((method) => (
                <button className="item" key={method} onClick={() => update(method)}>
                  {updateLabels[method]}
                  {method === "rebase" && "…"}
                </button>
              ))}
            </Menu>
          </span>
        )}
        {offers("approveRuns") && (
          <button className="pr-button" disabled={!!busy} onClick={askApprove}>
            <Play />
            Approve {waitingRuns === 1 ? "workflow" : waitingRuns + " workflows"}
          </button>
        )}
        {item.conflicts && item.state === "open" && handoff && (
          <button className="pr-button" onClick={() => handoff.start(conflictTask(item))}>
            <GitMergeConflict />
            Resolve conflicts
          </button>
        )}
        <ReviewButton item={item} act={act} />
        {(["draft", "close", "stack", "maintainerEdits", "revert", "deleteBranch"] as const).some(
          offers,
        ) && (
          <Menu title="More pull request actions" button={<Ellipsis />} iconOnly>
            {offers("stack") && (
              <button className="item" onClick={() => run("stack")}>
                <Layers />
                Stack on {base}
              </button>
            )}
            {offers("draft") && (
              <button className="item" onClick={() => run("draft")}>
                <GitPullRequestDraft />
                Convert to draft
              </button>
            )}
            {offers("maintainerEdits") && (
              <button
                className="item"
                role="menuitemcheckbox"
                aria-checked={!!maintainerEdits}
                data-tip="They can push to this branch. If your fork has workflows, this can also give access to its secrets."
                onClick={() => perform({ kind: "maintainerEdits", allow: !maintainerEdits })}
              >
                <UserPen />
                Allow edits from maintainers
                <span className="fill" />
                {maintainerEdits && <Check />}
              </button>
            )}
            {offers("revert") && (
              <button className="item" onClick={askRevert}>
                <Undo2 />
                Revert changes…
              </button>
            )}
            {offers("deleteBranch") && (
              <button className="item pr-bad" onClick={askDelete}>
                <Trash2 />
                Delete branch…
              </button>
            )}
            {offers("close") && (
              <button className="item pr-bad" onClick={askClose}>
                <CircleX />
                Close pull request…
              </button>
            )}
          </Menu>
        )}
      </div>
      {merge.blocked && now && <small className="pr-blocked">{merge.blocked}</small>}
      {stack && landing.some((layer) => layer.draft || layer.state !== "open") && (
        <small className="pr-blocked">
          The stack can merge once every pull request below is open and ready for review.
        </small>
      )}
      <Refused>{refused}</Refused>
      {dialog && <ConfirmDialog dialog={dialog} close={() => ask(undefined)} />}
    </>
  );
}
