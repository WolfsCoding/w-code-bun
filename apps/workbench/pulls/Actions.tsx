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
  type LucideIcon,
} from "lucide-react";
import {
  stackThrough,
  type MergeMethod,
  type PullAction,
  type PullDetail,
  type PullStack,
} from "../../../packages/pulls/model";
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

/** Merging and closing ask first. The other changes are easy to take back and happen at once. */
export function PullActions({ item, act }: { item: PullDetail; act: Act }) {
  const { merge, service, can, number, base, head } = item;
  const handoff = useHandoff();
  const [picked, pick] = useState<MergeMethod>();
  const [dialog, ask] = useState<Confirmation>();
  const [busy, setBusy] = useState<Immediate>();
  const [refused, refuse] = useState("");
  const method = picked && merge.methods.includes(picked) ? picked : merge.preferred;
  const offers = (kind: PullAction["kind"]) => can.includes(kind);
  async function run(kind: Immediate) {
    setBusy(kind);
    refuse("");
    try {
      await act({ kind });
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
      description: "It closes without merging. Its branch stays, and you can reopen it.",
      confirmLabel: "Close pull request",
      destructive: true,
      initialFocus: "cancel",
      onConfirm: () => act({ kind: "close" }),
    });
  const button = (kind: Immediate, label: string, Icon?: LucideIcon) => (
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
                    onClick={() => pick(name)}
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
        {item.conflicts && item.state === "open" && handoff && (
          <button className="pr-button" onClick={() => handoff.start(conflictTask(item))}>
            <GitMergeConflict />
            Resolve conflicts
          </button>
        )}
        <ReviewButton item={item} act={act} />
        {(offers("draft") || offers("close") || offers("stack")) && (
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
