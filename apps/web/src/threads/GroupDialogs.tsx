// Follows T3 Code's ThreadGroupDialog and ThreadGroupIconEditor.
import { useId, useState } from "react";
import { ListTree } from "@w-code/icons";
import type { ThreadGroup } from "@w-code/contracts";
import { Modal } from "../ui/dialogs";
import { TextField } from "../ui/TextField";
import { IconFields } from "../projects/IconPicker";
import { draftIcon, iconDraft } from "../projects/model";
import { ProjectIcon } from "../projects/ProjectIcon";
import { lower } from "../palette/match";
import { createGroup, nameLimit } from "../threadbar/groups";

export function GroupIcon({ group }: { group: ThreadGroup }) {
  return group.icon ? <ProjectIcon project={group} /> : <ListTree />;
}

/** Picks a group to join, or names a new one. */
export function AddToGroup({
  groups,
  moving,
  join,
  close,
}: {
  groups: ThreadGroup[];
  /** Whether the threads leave a group for it. */
  moving: boolean;
  join: (group: ThreadGroup) => void;
  close: () => void;
}) {
  const [name, setName] = useState("");
  const term = name.trim().toLowerCase();
  const named = groups.find((group) => group.name.toLowerCase() === term);
  const title = moving ? "Move to group" : "Add to group";
  const choose = (group: ThreadGroup) => {
    join(group);
    close();
  };
  return (
    <Modal label={title} className="wc-confirm th-group" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (term) choose(named ?? createGroup(name));
        }}
      >
        <div className="wc-confirm-copy">
          <h2>{title}</h2>
        </div>
        <div className="th-group-body">
          <TextField
            data-initial-focus
            aria-label="Group name"
            placeholder="Group name"
            autoComplete="off"
            maxLength={nameLimit}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {groups.length > 0 && (
            <div className="th-group-list scroll">
              {groups
                .filter((group) => lower(group.name).includes(lower(term)))
                .map((group) => (
                  <button key={group.id} type="button" onClick={() => choose(group)}>
                    <GroupIcon group={group} />
                    <span className="clip">{group.name}</span>
                  </button>
                ))}
            </div>
          )}
        </div>
        <div className="wc-confirm-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="wc-primary" disabled={!term}>
            {named ? title : "Create group"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function EditGroup({
  group,
  save,
  close,
}: {
  group: ThreadGroup;
  save: (group: ThreadGroup) => void;
  close: () => void;
}) {
  const descriptionId = useId();
  const [name, setName] = useState(group.name);
  const [draft, setDraft] = useState(() => iconDraft(group.icon, group.name));
  // Without a pick the group keeps the plain list icon.
  const [picked, setPicked] = useState(!!group.icon);
  const icon = picked ? draftIcon(draft) : undefined;
  const shown = { id: group.id, name: name.trim() || group.name, ...(icon && { icon }) };
  const ready = !!name.trim() && (!picked || !!icon);
  function submit() {
    if (!ready) return;
    save(shown);
    close();
  }
  return (
    <Modal
      label="Edit group"
      className="wc-confirm pj-picker th-group"
      descriptionId={descriptionId}
      close={close}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="wc-confirm-copy">
          <h2>Edit group</h2>
          <p id={descriptionId}>Change the group's name, icon, and color.</p>
        </div>
        <div className="pj-picker-body">
          <label>
            <span className="pj-picker-label">Name</span>
            <TextField
              data-initial-focus
              autoComplete="off"
              maxLength={nameLimit}
              aria-invalid={!name.trim()}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="pj-picker-preview th-group-preview">
            <GroupIcon group={shown} />
            <span className="clip fill">{shown.name}</span>
            {picked && (
              <button type="button" onClick={() => setPicked(false)}>
                Remove icon
              </button>
            )}
          </div>
          <IconFields
            draft={draft}
            setDraft={(next) => {
              setDraft(next);
              setPicked(true);
            }}
            submit={submit}
          />
        </div>
        <div className="wc-confirm-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="wc-primary" disabled={!ready}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
