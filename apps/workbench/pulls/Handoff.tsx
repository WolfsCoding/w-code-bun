import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { Hammer, MessageSquarePlus } from "lucide-react";
import type { Attachment } from "../../../packages/protocol";
import { linkOf, samePull, type PullDetail } from "../../../packages/pulls/model";
import { isClosed } from "../app/state";
import { commentAttachment, type LineComment } from "../changes/comments";
import type { PullProps } from "./index";
import { addTask, asksForWork, fixTask, remarkAttachment, type Finding, type Task } from "./findings";

type Handoff = {
  /** Whether the selected thread already works on this pull request. If not, a new one starts. */
  here: boolean;
  start: (task: Task) => void;
  fix: (finding: Finding) => void;
  /** Adds a remark to the message being written in the selected thread. */
  chat: (finding: Exclude<Finding, { kind: "run" }>) => void;
  lines: (comment: LineComment) => void;
};
const HandoffContext = createContext<Handoff | undefined>(undefined);
export const useHandoff = () => useContext(HandoffContext);

export function HandoffProvider({
  item,
  props,
  children,
}: {
  item?: PullDetail;
  props: Pick<PullProps, "thread" | "draft" | "addTask">;
  children: ReactNode;
}) {
  const { thread } = props;
  const here =
    !!item && !isClosed(thread) && !!thread.pullRequests?.some((link) => samePull(link, item));
  // These change with every render of the workbench, which must not draw a long diff again.
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const value = useMemo((): Handoff | undefined => {
    if (!item) return;
    const start = (task: Task) =>
      here
        ? latest.current.addTask(task, true)
        : latest.current.draft(linkOf(item), "", addTask({ draft: "" }, task));
    const attach = (attachment: Attachment) =>
      latest.current.addTask({ prompt: "", attachments: [attachment] });
    return {
      here,
      start,
      fix: (finding) => start(fixTask(item, finding)),
      chat: (finding) => attach(remarkAttachment(item, finding)),
      lines: (comment) =>
        attach(commentAttachment(comment, `pull request #${item.number} (${item.url})`)),
    };
  }, [item, here]);
  return <HandoffContext.Provider value={value}>{children}</HandoffContext.Provider>;
}

export function FixButton({ finding }: { finding: Finding }) {
  const handoff = useHandoff();
  if (!handoff) return null;
  return (
    <button
      type="button"
      className="pr-text-button"
      data-tip={handoff.here ? "Fix in this thread" : "Fix in a new thread"}
      onClick={() => handoff.fix(finding)}
    >
      <Hammer />
      Fix
    </button>
  );
}
/** What can be done in a chat with a review, a comment or a conversation. */
export function RemarkTools({ finding }: { finding: Exclude<Finding, { kind: "run" }> }) {
  const handoff = useHandoff();
  if (!handoff) return null;
  const open = finding.kind === "thread" ? !finding.thread.resolved : asksForWork(finding.remark);
  return (
    <>
      {open && <FixButton finding={finding} />}
      <button
        type="button"
        className="pr-text-button"
        data-tip="Add to the message in the selected thread"
        onClick={() => handoff.chat(finding)}
      >
        <MessageSquarePlus />
        Add to chat
      </button>
    </>
  );
}
