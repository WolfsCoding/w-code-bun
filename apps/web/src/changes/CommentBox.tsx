import { useLayoutEffect, useRef } from "react";
import { TextArea } from "../ui/TextField";
import { commentLabel, type LineComment } from "./comments";

/** Writes a comment under the lines it is about. */
export function CommentBox({
  comment,
  change,
  add,
  cancel,
}: {
  comment: LineComment;
  change: (text: string) => void;
  add: () => void;
  cancel: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  // Extending the lines moves the box, so it takes the focus again.
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
  const written = !!comment.text.trim();
  return (
    <form
      className="patch-comment"
      aria-label="Comment on lines"
      onSubmit={(e) => {
        e.preventDefault();
        if (written) add();
      }}
      // The diff around it moves its caret, copies and closes with these keys.
      onCopy={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && !written) cancel();
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && written) add();
      }}
    >
      <label>
        <span>
          Comment on {comment.start.line === comment.end.line ? "line" : "lines"} {commentLabel(comment)}
          <small>Shift+click a line number to include more lines</small>
        </span>
        <TextArea
          ref={input}
          rows={3}
          maxLength={10_000}
          placeholder="What should the agent know or change here?"
          value={comment.text}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <div className="row">
        <button type="button" onClick={cancel}>
          Cancel
        </button>
        <button
          className="wc-primary"
          disabled={!written}
          data-tip="Add to Message"
          aria-keyshortcuts="Control+Enter"
        >
          Add to Message
        </button>
      </div>
    </form>
  );
}
