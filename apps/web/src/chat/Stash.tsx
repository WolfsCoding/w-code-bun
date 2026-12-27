import { useEffect, useRef } from "react";
import { Bookmark, ChevronDown, ChevronUp, File, X } from "@w-code/icons";
import type { Stashed } from "@w-code/contracts";
import { plainMentions } from "@w-code/contracts/mentions";
import { shownKey } from "@w-code/preferences/keys";
import { age } from "../app/state";
import { Keys } from "../ui/Keys";

export const stashLimit = 100;

export function snippet({ text, attachments = [] }: Stashed) {
  const line = plainMentions(text).trim().replace(/\s+/g, " ");
  if (line) return line;
  return `(${attachments.length} attachment${attachments.length === 1 ? "" : "s"})`;
}

/** The list over the message box, or the tab that opens it. The box keeps the focus and its keys. */
export function StashMenu({
  entries,
  open,
  index,
  highlight,
  toggle,
  restore,
  remove,
}: {
  entries: Stashed[];
  open: boolean;
  index: number;
  highlight: (index: number) => void;
  toggle: () => void;
  restore: (entry: Stashed) => void;
  remove: (entry: Stashed) => void;
}) {
  const chosen = useRef<HTMLDivElement>(null);
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: "nearest" });
  }, [open, index]);
  if (!open)
    return entries.length ? (
      <button
        className="chat-stash-tab"
        aria-label={`Stashed prompts: ${entries.length}. Open stash.`}
        aria-expanded={false}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
      >
        <Bookmark />
        Stash
        <span>{entries.length}</span>
        <ChevronUp />
      </button>
    ) : null;
  return (
    <div className="chat-banner chat-stash" onMouseDown={(e) => e.preventDefault()}>
      <button className="row" aria-label="Close stash" aria-expanded onClick={toggle}>
        <Bookmark />
        <span className="fill">Stash</span>
        <span>{entries.length}</span>
        <ChevronDown />
      </button>
      <div className="scroll" role="list" aria-label="Stashed prompts">
        {!entries.length && (
          <p>
            Nothing stashed yet.
            {shownKey("stash") && (
              <>
                {" "}
                Press <Keys keys={shownKey("stash")} /> with a prompt in the composer to stash it.
              </>
            )}
          </p>
        )}
        {entries.map((entry, i) => {
          const images = entry.attachments?.filter((file) => file.image) ?? [];
          const files = (entry.attachments?.length ?? 0) - images.length;
          return (
            <div
              className={"row" + (i === index ? " chosen" : "")}
              role="listitem"
              key={entry.id}
              ref={i === index ? chosen : undefined}
              onMouseMove={() => highlight(i)}
            >
              <button
                className="clip fill"
                aria-label={"Restore stashed prompt: " + snippet(entry)}
                onClick={() => restore(entry)}
              >
                {snippet(entry)}
              </button>
              {images.slice(0, 3).map((file, i) => (
                <img key={i} src={file.image} alt="" />
              ))}
              {files > 0 && (
                <span className="row">
                  <File />
                  {files}
                </span>
              )}
              <time>{age(entry.at)}</time>
              <button data-tip aria-label="Delete stashed prompt" onClick={() => remove(entry)}>
                <X />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
