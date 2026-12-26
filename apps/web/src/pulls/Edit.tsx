import { useEffect, useState, type FormEvent } from "react";
import { Check, Pencil, Plus } from "@w-code/icons";
import type { PullDetail, PullOptions } from "@w-code/pulls/model";
import type { Act } from "./Actions";
import { Failure, Labels, Menu } from "./Controls";
import { reason, Refused } from "./Review";
import { useWorkspace } from "../app/workspace";
import { SearchField, TextArea, TextField } from "../ui/TextField";

const pickers = {
  reviewers: ["Request a review", "Search people with access"],
  labels: ["Edit labels", "Search labels"],
  assignees: ["Edit assignees", "Search people with access"],
} as const;

/** Each click on an entry sets or removes it at once, so that one refusal concerns one entry. */
export function Picker({ kind, item, act }: { kind: keyof typeof pickers; item: PullDetail; act: Act }) {
  const [title] = pickers[kind];
  if (!item.can.includes(kind)) return null;
  return (
    <Menu title={title} button={<Plus />} className="pr-text-button">
      {(shown) => shown && <Choices kind={kind} item={item} act={act} />}
    </Menu>
  );
}
function Choices({ kind, item, act }: { kind: keyof typeof pickers; item: PullDetail; act: Act }) {
  const ws = useWorkspace();
  const [search, find] = useState("");
  const [options, show] = useState<PullOptions>();
  // Whether the whole list is longer than its first page, which answers most searches.
  const [long, setLong] = useState(false);
  const [failure, fail] = useState("");
  const [retry, again] = useState(0);
  const [busy, setBusy] = useState("");
  const [refused, refuse] = useState("");
  const query = long ? search.trim() : "";
  useEffect(() => {
    let current = true;
    fail("");
    const timer = setTimeout(
      () =>
        ws
          .call("pullOptions", query)
          .then((found) => {
            if (!current) return;
            show(found);
            if (!query) setLong(found.more[kind === "labels" ? "labels" : "people"]);
          })
          .catch((error) => {
            if (current) fail(reason(error));
          }),
      query ? 250 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [ws, query, retry]);
  const picked = {
    labels: item.labels.map((label) => label.name),
    assignees: item.assignees,
    reviewers: item.requested,
  }[kind];
  const offered = kind === "labels" ? options?.labels.map((label) => label.name) : options?.people;
  const names = [...new Set([...picked, ...(offered ?? [])])].filter(
    (name) =>
      name.toLowerCase().includes(search.trim().toLowerCase()) &&
      !(kind === "reviewers" && name === item.author),
  );
  async function toggle(name: string) {
    if (busy) return;
    setBusy(name);
    refuse("");
    const on = picked.includes(name);
    try {
      await act({ kind, add: on ? [] : [name], remove: on ? [name] : [] });
    } catch (error) {
      refuse(reason(error));
    } finally {
      setBusy("");
    }
  }
  return (
    <>
      <SearchField
        autoFocus
        aria-label={pickers[kind][1]}
        placeholder={pickers[kind][1]}
        value={search}
        onChange={(e) => find(e.target.value)}
      />
      <Refused>{refused}</Refused>
      <div className="scroll pr-options" aria-busy={!!busy}>
        {names.map((name) => {
          const label = [...item.labels, ...(options?.labels ?? [])].find((l) => l.name === name);
          return (
            <button
              className="item"
              role="checkbox"
              aria-checked={picked.includes(name)}
              aria-disabled={!!busy}
              key={name}
              onClick={() => toggle(name)}
            >
              {kind === "labels" && label ? (
                <Labels labels={[label]} />
              ) : (
                <span className="clip">{name}</span>
              )}
              {name.includes("/") && kind === "reviewers" && <small>team</small>}
              <span className="fill" />
              {picked.includes(name) && <Check />}
            </button>
          );
        })}
      </div>
      {failure ? (
        <Failure message={failure} retry={() => again((n) => n + 1)} />
      ) : (
        !names.length && <p>{options ? "Nothing matches that." : "Loading…"}</p>
      )}
      {long && !search && <p>There are more than these. Search to find them.</p>}
    </>
  );
}

/** The title, which turns into a form for the title and the description. */
export function Heading({ item, act }: { item: PullDetail; act: Act }) {
  const [from, edit] = useState<{ title: string; body: string }>();
  if (from) return <EditForm from={from} act={act} close={() => edit(undefined)} />;
  return (
    <h2 dir="auto">
      {item.title}{" "}
      {item.can.includes("edit") && (
        <button
          className="pr-text-button"
          data-tip
          aria-label="Edit title and description"
          onClick={() => edit({ title: item.title, body: item.body })}
        >
          <Pencil />
        </button>
      )}
    </h2>
  );
}
function EditForm({
  from,
  act,
  close,
}: {
  from: { title: string; body: string };
  act: Act;
  close: () => void;
}) {
  const [title, setTitle] = useState(from.title);
  const [body, setBody] = useState(from.body);
  const [busy, setBusy] = useState(false);
  const [refused, refuse] = useState("");
  const changed = title !== from.title || body !== from.body;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !title.trim()) return;
    setBusy(true);
    refuse("");
    try {
      if (changed) await act({ kind: "edit", title, body, from });
      close();
    } catch (error) {
      setBusy(false);
      refuse(reason(error));
    }
  }
  return (
    <form
      className="pr-composer pr-edit"
      aria-busy={busy}
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        // Unclaimed, it would leave the pull request.
        e.preventDefault();
        if (!changed) close();
      }}
    >
      <TextField
        aria-label="Title"
        placeholder="Title"
        autoFocus
        maxLength={256}
        readOnly={busy}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <TextArea
        aria-label="Description"
        placeholder="Description"
        maxLength={65536}
        readOnly={busy}
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      <Refused>{refused}</Refused>
      <div className="pr-buttons">
        <button type="button" className="pr-button" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button type="submit" className="pr-button pr-primary" disabled={busy || !title.trim()}>
          Save
        </button>
      </div>
    </form>
  );
}
