import { Fragment, type ReactNode } from "react";
import { usePullLink } from "../pulls/usePullLink";
import { findMentions } from "@w-code/contracts/mentions";
import { openQuote, quoteTip } from "./reply/quotes";

/** A sent message with its mentions as chips. Pull requests and issues stay links. */
export function MentionText({ text }: { text: string }) {
  const openPull = usePullLink();
  const parts: ReactNode[] = [];
  let at = 0;
  for (const { mention, label, start, end } of findMentions(text)) {
    parts.push(text.slice(at, start));
    at = end;
    if (mention.kind === "quote") {
      parts.push(
        <button
          className="chat-mention"
          data-kind="quote"
          data-tip={quoteTip(mention)}
          onClick={(e) => openQuote(e.currentTarget, mention)}
        >
          {label}
        </button>,
      );
      continue;
    }
    if (mention.kind !== "pull" && mention.kind !== "issue") {
      parts.push(
        <span className="chat-mention" data-kind={mention.kind}>
          {label}
        </span>,
      );
      continue;
    }
    const href = text.slice(text.lastIndexOf("(", end) + 1, end - 1);
    parts.push(
      <a
        className="chat-mention"
        data-kind={mention.kind}
        target="_blank"
        rel="noopener noreferrer"
        href={href}
        onClick={mention.kind === "pull" ? openPull : undefined}
      >
        {label}
      </a>,
    );
  }
  parts.push(text.slice(at));
  return parts.map((part, i) => <Fragment key={i}>{part}</Fragment>);
}
