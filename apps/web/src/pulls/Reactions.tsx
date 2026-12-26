import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { SmilePlus } from "@w-code/icons";
import {
  pullRef,
  reactions,
  type PullDetail,
  type PullReactions,
  type Reaction,
} from "@w-code/pulls/model";
import { useWorkspace } from "../app/workspace";
import { Menu } from "./Controls";

const emoji: Record<Reaction, string> = {
  "thumbs up": "👍",
  "thumbs down": "👎",
  laugh: "😄",
  hooray: "🎉",
  confused: "😕",
  heart: "❤️",
  rocket: "🚀",
  eyes: "👀",
};

type Subject = PullReactions[string];
function toggled({ given, ...subject }: Subject, name: Reaction, on: boolean, viewer: string): Subject {
  const old = given.find((one) => one.name === name) ?? { name, count: 0, mine: false, people: [] };
  if (old.mine === on) return { ...subject, given };
  const others = old.people.filter((person) => person !== viewer);
  const changed = {
    name,
    mine: on,
    count: old.count + (on ? 1 : -1),
    people: on ? [viewer, ...others] : others,
  };
  return {
    ...subject,
    given: reactions.flatMap((each) => {
      const shown = each === name ? changed : given.find((one) => one.name === each);
      return shown?.count ? shown : [];
    }),
  };
}

type Shown = {
  all: PullReactions;
  viewer: string;
  react: (subject: string, reaction: Reaction, on: boolean) => Promise<void>;
};
const ReactionsContext = createContext<Shown | undefined>(undefined);

/** Reads the reactions of everything on the page at once, and again with every refresh. */
export function ReactionsProvider({ item, children }: { item?: PullDetail; children: ReactNode }) {
  const ws = useWorkspace();
  const [all, setAll] = useState<PullReactions>({});
  /** Two quick clicks reach GitHub in their order. */
  const writes = useRef(Promise.resolve<unknown>(undefined));
  /** Counts what was started and finished here, which an answer from before does not have. */
  const changes = useRef(0);
  useEffect(() => {
    if (!item?.id || !item.can.includes("react")) return;
    let current = true;
    const ids = [
      item.id,
      ...[...item.events, ...item.threads.flatMap((t) => t.comments)].map((c) => c.id),
    ];
    async function read() {
      await writes.current;
      const before = changes.current;
      const found = await ws.call("pullReactions", pullRef(item!), ids);
      if (!current) return;
      if (before === changes.current) setAll(found);
      else await read();
    }
    // The page is complete without them.
    read().catch(() => {});
    return () => {
      current = false;
    };
  }, [ws, item]);
  if (!item) return children;
  const change = (subject: string, reaction: Reaction, on: boolean) =>
    setAll((old) =>
      old[subject] ? { ...old, [subject]: toggled(old[subject], reaction, on, item.viewer) } : old,
    );
  async function react(subject: string, reaction: Reaction, on: boolean) {
    change(subject, reaction, on);
    changes.current++;
    const write = writes.current.then(() =>
      ws.call("pullAction", pullRef(item!), { kind: "react", subject, reaction, on }),
    );
    writes.current = write.catch(() => {}).then(() => changes.current++);
    try {
      await write;
    } catch (error) {
      change(subject, reaction, !on);
      throw error;
    }
  }
  return <ReactionsContext value={{ all, viewer: item.viewer, react }}>{children}</ReactionsContext>;
}

export function ReactionBar({ subject }: { subject?: string }) {
  const shown = useContext(ReactionsContext);
  const [refused, refuse] = useState("");
  const found = subject ? shown?.all[subject] : undefined;
  if (!shown || !subject || !found || (!found.can && !found.given.length)) return null;
  const { can, given } = found;
  function toggle(name: Reaction, on: boolean) {
    refuse("");
    shown!.react(subject!, name, on).catch((error: Error) => refuse(error.message));
  }
  return (
    <div className="pr-reactions" role="group" aria-label="Reactions">
      {given.map(({ name, count, mine, people }) => (
        <button
          type="button"
          key={name}
          aria-label={`${name}, ${count}`}
          aria-pressed={mine}
          disabled={!can}
          data-tip={
            people.join(", ") + (count > people.length ? ` and ${count - people.length} more` : "")
          }
          onClick={() => toggle(name, !mine)}
        >
          <span aria-hidden>{emoji[name]}</span>
          {count}
        </button>
      ))}
      {can && (
        <Menu title="Add a reaction" button={<SmilePlus />} className="pr-add-reaction">
          <div className="pr-emoji">
            {reactions.map((name) => {
              const mine = !!given.find((one) => one.name === name)?.mine;
              return (
                <button
                  type="button"
                  key={name}
                  aria-label={name}
                  aria-pressed={mine}
                  onClick={() => toggle(name, !mine)}
                >
                  {emoji[name]}
                </button>
              );
            })}
          </div>
        </Menu>
      )}
      {refused && (
        <small className="pr-refused" role="alert">
          {refused}
        </small>
      )}
    </div>
  );
}
