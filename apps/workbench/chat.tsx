import { useState } from "react";
import {
  Pin,
  GitFork,
  Search,
  SquarePen,
  ChevronRight,
  FolderOpen,
  Command,
  LoaderCircle,
  ChevronDown,
} from "lucide-react";
import { age } from "./state";
import type { Info, Thread, State, Provider } from "../../packages/protocol";

export const names = { claude: "Claude Code", codex: "Codex" };
export function Badge({ name }: { name: string }) {
  return <span className="badge">{(name[0] + name.slice(-1)).toUpperCase()}</span>;
}
function Logo({ id }: { id: Provider }) {
  return <img className="provider" alt={names[id]} src={"/" + id + ".svg"} />;
}
type Common = { info: Info; thread: Thread; status: Record<string, string>; menu: () => void };
export function Sidebar({
  info,
  thread,
  status,
  state,
  select,
  create,
  menu,
  explore,
}: { state: State; select: (id: string) => void; create: () => void; explore: () => void } & Common) {
  const [query, filter] = useState("");
  const [settled, toggle] = useState(false);
  const threads = state.threads
    .filter((t) =>
      (t.title + " " + t.messages.map((m) => m.text).join(" "))
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);
  const archived = threads.filter((t) => t.settled);
  function row(t: Thread) {
    return (
      <button
        key={t.id}
        title={t.title}
        className={"thread " + (t.id === thread.id ? "current" : "")}
        onClick={() => select(t.id)}
      >
        <div className="row meta">
          {t.pinned && <Pin />}
          {t.parent && <GitFork />}
          <Badge name={info.name} />
          <span className="clip">{info.name}</span>
          <span className="fill" />
          {age(t.updated)}
        </div>
        <div className="row subject">
          <span className="clip fill">{t.title}</span>
          {status[t.id] ? <LoaderCircle className="spin" /> : <Logo id={t.provider} />}
        </div>
      </button>
    );
  }
  return (
    <aside className="sidebar pane">
      <div className="row thread-search">
        <Search />
        <input
          placeholder="Search"
          aria-label="Search threads"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <button title="New thread" onClick={create}>
          <SquarePen />
        </button>
      </div>
      <section className="scroll fill">
        {threads.filter((t) => !t.settled).map(row)}
        {!threads.length && <p className="muted">No matching threads</p>}
      </section>
      <button className="settled" onClick={() => toggle(!settled)}>
        Settled
        <span className="fill" />
        {archived.length}
        {settled ? <ChevronDown /> : <ChevronRight />}
      </button>
      {(settled || query) && <div className="scroll archives">{archived.map(row)}</div>}
      <div className="row bottom">
        <button onClick={explore}>
          <FolderOpen />
          Files
        </button>
        <button onClick={menu}>
          <Command />
          Commands
        </button>
      </div>
    </aside>
  );
}
export { Chat } from "./chat/Chat";
