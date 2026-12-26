// Follows T3 Code's ComposerCommandMenu.tsx.
import { Bug, MessagesSquare } from "@w-code/icons";
import { FileIcon } from "../explorer/FileIcon";
import { folderIcon, iconFilter, iconUrl } from "../explorer/icons";
import { Glyph } from "../pulls/Controls";
import type { Suggestion } from "./commands";
import { Logo } from "./Controls";

const kinds: Record<string, string> = {
  $: "skills",
  ":": "skills",
  "@": "files, threads, projects or models",
  "#": "pull requests or issues",
  "/": "commands",
};

function FolderIcon({ path }: { path: string }) {
  const icon = folderIcon(path, false);
  return <img src={iconUrl(icon)} alt="" width="16" height="16" style={{ filter: iconFilter(icon) }} />;
}

function Icon({ item, file }: { item: Suggestion; file: boolean }) {
  if (item.provider) return <Logo id={item.provider} />;
  if (item.pull) return <Glyph item={item.pull} />;
  if (item.group === "Issues") return <Bug />;
  if (item.group === "Threads") return <MessagesSquare />;
  if (item.group === "Projects") return <FolderIcon path={item.name} />;
  if (!file) return null;
  return item.directory ? <FolderIcon path={item.path!} /> : <FileIcon path={item.path!} />;
}

function Row({ item, trigger }: { item: Suggestion; trigger: string }) {
  if (trigger === "@" && item.path) {
    const slash = item.path.lastIndexOf("/");
    return (
      <>
        <Icon item={item} file />
        <span className="clip name">{item.path.slice(slash + 1) + (item.directory ? "/" : "")}</span>
        <small className="clip" dir="ltr">
          {item.hint ?? item.path.slice(0, Math.max(0, slash))}
        </small>
      </>
    );
  }
  if (trigger === "`")
    return (
      <>
        <span className="clip name">{item.hint}</span>
        <small className="clip">{item.name}</small>
      </>
    );
  const sign = item.mention ? "" : (item.sign ?? trigger);
  return (
    <>
      <Icon item={item} file={false} />
      <span className="clip name">{sign + item.name}</span>
      <small className="clip">{item.hint}</small>
    </>
  );
}

/** What the word before the cursor can become. The message box keeps the focus and has the keys. */
export function SuggestionMenu({
  trigger,
  items,
  index,
  loading,
  note,
  pick,
}: {
  trigger: string;
  items: Suggestion[];
  index: number;
  loading: boolean;
  note?: string;
  pick: (item: Suggestion) => void;
}) {
  // ":" also starts a smiley, and a code block can name any language.
  if ((trigger === ":" || trigger === "`") && !items.length) return null;
  const headed = items.some((item) => item.group);
  const groupOf = (item?: Suggestion) => item && (item.group ?? (headed ? "Files" : undefined));
  return (
    <div className="chat-suggestions scroll" role="listbox" aria-label="Suggestions">
      {(note || !items.length) && (
        <p>{note ?? (loading ? "Loading " : "No matching ") + kinds[trigger]}</p>
      )}
      {items.map((item, i) => {
        const group = groupOf(item);
        return [
          group && group !== groupOf(items[i - 1]) && (
            <div className="group" key={group} role="presentation">
              {group}
            </div>
          ),
          <button
            className="item"
            role="option"
            aria-selected={i === index}
            ref={(node) => {
              if (i === index) node?.scrollIntoView({ block: "nearest" });
            }}
            key={item.mention || item.path || item.name}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(item)}
          >
            <Row {...{ item, trigger }} />
          </button>,
        ];
      })}
    </div>
  );
}
