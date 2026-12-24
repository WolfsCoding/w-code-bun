import { Fragment, type ReactNode } from "react";
import { pullReference } from "../../../packages/pulls/model";
import { findMentions } from "../../../packages/protocol/mentions";
import { usePreferences } from "../settings/context";
import { openQuote, quoteTip } from "./reply/quotes";

/** A sent message with its mentions as chips. Pull requests and issues stay links. */
export function MentionText({ text }: { text: string }) {
  const { openPullsInApp } = usePreferences();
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
    const pull = openPullsInApp && mention.kind === "pull" && pullReference(href);
    parts.push(
      <a
        className="chat-mention"
        data-kind={mention.kind}
        target="_blank"
        rel="noopener noreferrer"
        href={href}
        onClick={(e) => {
          if (!pull || e.ctrlKey || e.metaKey || e.shiftKey) return;
          e.preventDefault();
          window.dispatchEvent(new CustomEvent("wcb:open-pulls", { detail: pull }));
        }}
      >
        {label}
      </a>,
    );
  }
  parts.push(text.slice(at));
  return parts.map((part, i) => <Fragment key={i}>{part}</Fragment>);
}
