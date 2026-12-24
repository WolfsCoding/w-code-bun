// Follows T3 Code's projectScriptEditor.
import { createElement, useState, type FormEvent, type KeyboardEvent } from "react";
import { chord, commandIds, commands, normalKey, rulesOf } from "../../../packages/preferences/keymap";
import type { ProjectAction } from "../../../packages/protocol";
import { actionIcons } from "../../../packages/protocol/project";
import { Modal } from "../ui/dialogs";
import { usePreferences } from "../settings/context";
import { shortcutText } from "../ui/shortcut";
import { actionGlyphs } from "./ActionButtons";
import { actionProblem, glyphLabel } from "./model";

function Option({
  label,
  value,
  nested,
  update,
}: {
  label: string;
  value: boolean;
  nested?: boolean;
  update: (value: boolean) => void;
}) {
  return (
    <label className="pj-option" data-nested={nested}>
      <input type="checkbox" checked={value} onChange={(e) => update(e.target.checked)} />
      {label}
    </label>
  );
}

export function ActionEditor({
  action,
  saved,
  save,
  remove,
  close,
}: {
  /** The action to edit, or undefined for a new one. */
  action?: ProjectAction;
  saved: ProjectAction[];
  save: (action: ProjectAction) => void;
  remove: (action: ProjectAction) => void;
  close: () => void;
}) {
  const preferences = usePreferences();
  const [draft, setDraft] = useState<ProjectAction>(
    () => action ?? { id: crypto.randomUUID(), name: "", command: "", icon: "play" },
  );
  const [problem, setProblem] = useState<string>();
  const title = action ? "Edit action" : "Add action";
  function edit(patch: Partial<ProjectAction>) {
    setDraft({ ...draft, ...patch });
    setProblem(undefined);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const key = draft.shortcut && normalKey(draft.shortcut);
    const command = commandIds.find((id) =>
      rulesOf(preferences.bindings, id).some((rule) => normalKey(rule.key) === key),
    );
    const found = actionProblem(draft, saved, command && commands[command].title);
    if (found) return setProblem(found);
    save(draft);
    close();
  }
  function record(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Tab" || e.key === "Escape" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Backspace" || e.key === "Delete") return edit({ shortcut: undefined });
    const shortcut = chord(e);
    if (!shortcut) return;
    if (!shortcut.startsWith("Ctrl+")) return setProblem("Include Ctrl or Command in the shortcut.");
    edit({ shortcut });
  }
  return (
    <Modal label={title} className="wc-confirm pj-action" dismissable={false} close={close}>
      <form onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>{title}</h2>
          <p>Runs in a new terminal of the thread, in the folder the thread works in.</p>
        </div>
        <div className="pj-picker-body">
          <label className="pj-picker-field">
            <span className="pj-picker-label">Name</span>
            <input
              type="text"
              data-initial-focus
              placeholder="Test"
              autoComplete="off"
              maxLength={100}
              value={draft.name}
              onChange={(e) => edit({ name: e.target.value })}
            />
          </label>
          <div>
            <p className="pj-picker-label">Icon</p>
            <div className="pj-grid" role="group" aria-label="Action icon">
              {actionIcons.map((icon) => (
                <button
                  key={icon}
                  type="button"
                  data-tip
                  aria-label={glyphLabel(icon)}
                  aria-pressed={draft.icon === icon}
                  onClick={() => edit({ icon })}
                >
                  {createElement(actionGlyphs[icon])}
                </button>
              ))}
            </div>
          </div>
          <label className="pj-picker-field">
            <span className="pj-picker-label">Command</span>
            <input
              type="text"
              className="pj-command"
              placeholder="bun test"
              autoComplete="off"
              spellCheck={false}
              maxLength={4096}
              value={draft.command}
              onChange={(e) => edit({ command: e.target.value })}
            />
          </label>
          <label className="pj-picker-field">
            <span className="pj-picker-label">Shortcut</span>
            <input
              type="text"
              readOnly
              data-recording
              aria-label="Shortcut"
              placeholder="Press shortcut"
              value={draft.shortcut ? shortcutText(draft.shortcut) : ""}
              onKeyDown={record}
            />
            <small>Optional. Backspace clears it.</small>
          </label>
          <fieldset className="pj-options">
            <legend className="pj-picker-label">Run by itself</legend>
            <Option
              label="When a worktree is created"
              value={!!draft.runOnWorktreeCreate}
              update={(on) => edit({ runOnWorktreeCreate: on || undefined, async: undefined })}
            />
            {draft.runOnWorktreeCreate && (
              <Option
                nested
                label="Hold messages until it succeeds"
                value={draft.async === false}
                update={(on) => edit({ async: on ? false : undefined })}
              />
            )}
            <Option
              label="When the last thread in a worktree settles"
              value={!!draft.runOnSettle}
              update={(on) => edit({ runOnSettle: on || undefined })}
            />
          </fieldset>
          <Option
            label="Stop it when its thread settles"
            value={!!draft.stopOnSettle}
            update={(on) => edit({ stopOnSettle: on || undefined })}
          />
          <label className="pj-picker-field">
            <span className="pj-picker-label">Preview address</span>
            <input
              type="text"
              className="pj-command"
              placeholder="http://localhost:3000"
              autoComplete="off"
              spellCheck={false}
              maxLength={2048}
              value={draft.previewUrl ?? ""}
              onChange={(e) => edit({ previewUrl: e.target.value || undefined })}
            />
          </label>
          {draft.previewUrl && (
            <Option
              label="Open the preview once its server answers"
              value={!!draft.autoOpenPreview}
              update={(on) => edit({ autoOpenPreview: on || undefined })}
            />
          )}
          {problem && <p role="alert">{problem}</p>}
        </div>
        <div className="wc-confirm-actions">
          {action && (
            <button type="button" className="wc-danger" onClick={() => remove(action)}>
              Delete action…
            </button>
          )}
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="wc-primary">Save action</button>
        </div>
      </form>
    </Modal>
  );
}
