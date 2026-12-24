import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { AddedProject, SavedSession, Thread } from "../../../packages/protocol";
import type { Preferences } from "../../../packages/preferences";
import { call } from "../app/api";
import { modelsOf, names } from "../chat/models";
import { liveModels } from "../chat/useModels";
import { Modal } from "../ui/dialogs";
import { age } from "../app/state";
import { byFolder, importedSessions, importedThread } from "./imports";
import "./threads.css";

type Props = {
  threads: Thread[];
  preferencesOf: (project: string) => Preferences;
  /** Takes in a folder that became a project for its conversations. */
  attach: (added: AddedProject) => void;
  done: (threads: Thread[], notice: string) => void;
  close: () => void;
};
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const count = (amount: number) => amount + (amount === 1 ? " conversation" : " conversations");

export function ImportDialog({ threads, preferencesOf, attach, done, close }: Props) {
  const [sessions, setSessions] = useState<SavedSession[]>();
  const [query, setQuery] = useState("");
  const [chosen, choose] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<string>();
  const [problem, setProblem] = useState("");
  const description = useId();
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    call("savedSessions").then(setSessions, (error) => {
      setProblem(messageOf(error));
      setSessions([]);
    });
    return () => {
      open.current = false;
    };
  }, []);
  const known = useMemo(() => importedSessions(threads), [threads]);
  const groups = useMemo(() => byFolder(sessions ?? [], query), [sessions, query]);
  const available = (session: SavedSession) => !session.missing && !known.has(session.id);

  function toggle(items: SavedSession[], on: boolean) {
    const next = new Set(chosen);
    for (const { id } of items)
      if (on) next.add(id);
      else next.delete(id);
    choose(next);
  }
  async function submit() {
    if (progress || !chosen.size || !sessions) return;
    const picked = sessions.filter((session) => chosen.has(session.id));
    const added = new Map<string, NonNullable<SavedSession["home"]>>();
    const imported: Thread[] = [];
    const failed: string[] = [];
    let shortened = 0;
    for (const [index, session] of picked.entries()) {
      setProgress(`Importing ${index + 1} of ${picked.length}…`);
      try {
        const conversation = await call("readSession", session.provider, session.id);
        let home = session.home ?? added.get(session.folder);
        if (!home) {
          const project = await call("addProject", session.folder);
          if (!project) throw Error("The folder could not be added.");
          attach(project);
          home = { project: project.project.id };
          added.set(session.folder, home);
        }
        const defaults = preferencesOf(home.project);
        // A retired model could not answer, so the CLI's own choice takes its place.
        const listed = modelsOf(liveModels(), session).some((m) => m.id === conversation.model);
        const preferred = defaults[session.provider === "codex" ? "codexModel" : "claudeModel"];
        const thread = importedThread(session, conversation, home, {
          model: listed ? conversation.model : preferred,
          access: defaults.defaultAccess,
          effort: defaults.effort || undefined,
        });
        // The list keeps the order the conversations were used in.
        imported.push({ ...thread, updated: thread.updated - index });
        if (conversation.omitted) shortened++;
      } catch (error) {
        failed.push(session.title + ": " + messageOf(error));
      }
    }
    const notice = [
      imported.length ? "Imported " + count(imported.length) + "." : "",
      shortened ? "Long ones show only their latest messages. The agent still knows the rest." : "",
      failed.length ? "Not imported: " + failed.join(" ") : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (imported.length) return done(imported, notice);
    if (!open.current) return;
    setProgress(undefined);
    setProblem(failed.join("\n"));
  }
  return (
    <Modal
      label="Import conversations"
      descriptionId={description}
      className="wc-confirm th-import"
      close={() => !progress && close()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="wc-confirm-copy">
          <h2>Import conversations</h2>
          <p id={description}>
            Continue what you started in Claude Code or Codex. The saved conversations stay as they are.
          </p>
          {problem && <p role="alert">{problem}</p>}
        </div>
        <div className="wc-command-input">
          <Search />
          <input
            data-initial-focus
            type="search"
            aria-label="Search conversations"
            placeholder="Search by title or folder"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
          />
        </div>
        <div className="th-import-list" aria-busy={!sessions} inert={!!progress}>
          {groups.map(({ folder, sessions: items }) => {
            const ready = items.filter(available);
            const on = ready.filter((item) => chosen.has(item.id)).length;
            return (
              <section key={folder} aria-label={folder}>
                <label className="th-import-folder">
                  <input
                    type="checkbox"
                    className="wc-check"
                    disabled={!ready.length}
                    checked={!!ready.length && on === ready.length}
                    ref={(node) => {
                      if (node) node.indeterminate = on > 0 && on < ready.length;
                    }}
                    onChange={(e) => toggle(ready, e.target.checked)}
                  />
                  <span className="clip" data-tip={folder}>
                    {folder}
                  </span>
                  {items[0].missing && <small>Folder not found</small>}
                </label>
                {items.map((item) => (
                  <label key={item.id} className="th-import-row">
                    <input
                      type="checkbox"
                      className="wc-check"
                      disabled={!available(item)}
                      checked={chosen.has(item.id)}
                      onChange={(e) => toggle([item], e.target.checked)}
                    />
                    <img alt={names[item.provider]} src={"/" + item.provider + ".svg"} />
                    <span className="clip">{item.title}</span>
                    <small>{known.has(item.id) ? "Imported" : age(item.updated)}</small>
                  </label>
                ))}
              </section>
            );
          })}
          {!groups.length && (
            <p role="status">
              {!sessions
                ? "Looking for conversations…"
                : query.trim()
                  ? "No conversations match."
                  : "No saved Claude Code or Codex conversations were found."}
            </p>
          )}
        </div>
        <div className="wc-confirm-actions" aria-busy={!!progress}>
          <span role="status">{progress}</span>
          <button type="button" disabled={!!progress} onClick={close}>
            Cancel
          </button>
          <button className="wc-primary" disabled={!!progress || !chosen.size}>
            {chosen.size ? "Import " + count(chosen.size) : "Import"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
