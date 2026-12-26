// Follows T3 Code's projectScriptEditor.
import { createElement, useId, useState, type FormEvent, type KeyboardEvent } from "react";
import { X } from "@w-code/icons";
import { chord, commandIds, commands, normalKey, rulesOf } from "@w-code/preferences/keymap";
import type { ProjectAction } from "@w-code/contracts";
import { actionIcons, type ActionIcon } from "@w-code/contracts/project";
import { rich, t } from "../i18n";
import { Button } from "../ui/Button";
import { DialogButton, Modal, Popover } from "../ui/dialogs";
import { usePreferences } from "../settings/context";
import { shortcutText } from "../ui/shortcut";
import { Switch } from "../ui/Switch";
import { TextField } from "../ui/TextField";
import { actionGlyphs } from "./ActionButtons";
import { actionProblem, glyphLabel } from "./model";

function IconPicker({ icon, choose }: { icon: ActionIcon; choose: (icon: ActionIcon) => void }) {
  const [anchor, open] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button
        variant="outline"
        className="pj-action-icon"
        aria-label={t("Choose icon")}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => open(anchor ? null : e.currentTarget)}
      >
        {createElement(actionGlyphs[icon])}
      </Button>
      {anchor && (
        <Popover
          anchor={anchor}
          align="start"
          label={t("Choose icon")}
          className="pj-action-icons"
          onClose={() => open(null)}
        >
          {actionIcons.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={item === icon}
              onClick={() => {
                choose(item);
                open(null);
              }}
            >
              {createElement(actionGlyphs[item])}
              {t(glyphLabel(item))}
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}

type OptionProps = {
  label: string;
  value: boolean | undefined;
  disabled?: boolean;
  update: (value: boolean) => void;
};
const Option = ({ label, value = false, disabled, update }: OptionProps) => (
  <label className="pj-option" data-disabled={disabled}>
    {label}
    <Switch label={label} checked={value} disabled={disabled} onChange={update} />
  </label>
);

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
  const id = useId();
  const [draft, setDraft] = useState<ProjectAction>(
    () => action ?? { id: crypto.randomUUID(), name: "", command: "", icon: "play" },
  );
  const [problem, setProblem] = useState<string>();
  // Another window can remove the action. Saving would then bring it back.
  const [removed, setRemoved] = useState(false);
  if (action && !removed && !saved.some((item) => item.id === action.id)) setRemoved(true);
  const title = action ? t("Edit Action") : t("Add Action");
  const preview = !!draft.previewUrl?.trim();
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
    const found =
      actionProblem(draft, saved, command && commands[command].title) ??
      (removed ? t("Script not found.") : undefined);
    if (found) return setProblem(found);
    save(draft);
    close();
  }
  function record(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Tab" || e.nativeEvent.isComposing) return;
    const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
    if (e.key === "Escape" && plain) return;
    e.preventDefault();
    e.stopPropagation();
    if ((e.key === "Backspace" || e.key === "Delete") && plain) return edit({ shortcut: undefined });
    const shortcut = !e.getModifierState("AltGraph") && chord(e);
    if (shortcut) edit({ shortcut });
  }
  return (
    <Modal label={title} className="wc-wizard pj-editor" dismissable={false} close={close}>
      <Button
        size="icon-sm"
        variant="muted"
        className="wc-wizard-close"
        aria-label={t("Close")}
        onClick={close}
      >
        <X />
      </Button>
      <header>
        <h2>{title}</h2>
        <p>{t("Actions are project-scoped commands you can run from the top bar or keybindings.")}</p>
      </header>
      <form onSubmit={submit}>
        <div className="pj-action-body">
          <div className="pj-field">
            <label htmlFor={id + "name"}>{t("Name")}</label>
            <div>
              <IconPicker icon={draft.icon} choose={(icon) => edit({ icon })} />
              <TextField
                id={id + "name"}
                data-initial-focus
                placeholder={t("Test")}
                autoComplete="off"
                maxLength={100}
                value={draft.name}
                onChange={(e) => edit({ name: e.target.value })}
              />
            </div>
          </div>
          <div className="pj-field">
            <label htmlFor={id + "shortcut"}>{t("Keybinding")}</label>
            <TextField
              id={id + "shortcut"}
              readOnly
              data-recording
              aria-describedby={id + "shortcut-hint"}
              placeholder={t("Press shortcut")}
              value={draft.shortcut ? shortcutText(draft.shortcut) : ""}
              onKeyDown={record}
            />
            <p id={id + "shortcut-hint"}>
              {rich(
                "Press a shortcut. Use {key} to clear. Projects using the same action share its shortcut.",
                { key: <code>Backspace</code> },
              )}
            </p>
          </div>
          <div className="pj-field">
            <label htmlFor={id + "command"}>{t("Command")}</label>
            <TextField
              id={id + "command"}
              code
              placeholder="bun test"
              autoComplete="off"
              spellCheck={false}
              maxLength={4096}
              value={draft.command}
              onChange={(e) => edit({ command: e.target.value })}
            />
          </div>
          <div className="pj-field">
            <label htmlFor={id + "preview"}>{t("Preview URL (optional)")}</label>
            <TextField
              id={id + "preview"}
              aria-describedby={id + "preview-hint"}
              placeholder="http://localhost:5173"
              autoComplete="off"
              spellCheck={false}
              maxLength={2048}
              value={draft.previewUrl ?? ""}
              onChange={(e) => edit({ previewUrl: e.target.value || undefined })}
            />
            <p id={id + "preview-hint"}>{t("Open this URL when this action runs.")}</p>
          </div>
          <Option
            label={t("Run automatically on worktree creation")}
            value={draft.runOnWorktreeCreate}
            update={(on) => edit({ runOnWorktreeCreate: on || undefined })}
          />
          <Option
            label={t("Wait for it to finish before the agent starts")}
            value={draft.async === false}
            disabled={!draft.runOnWorktreeCreate}
            update={(on) => edit({ async: on ? false : undefined })}
          />
          <Option
            label={t("Run in the thread’s worktree when the thread settles")}
            value={draft.runOnSettle}
            update={(on) => edit({ runOnSettle: on || undefined })}
          />
          <Option
            label={t("Stop this action when the thread settles")}
            value={draft.stopOnSettle}
            update={(on) => edit({ stopOnSettle: on || undefined })}
          />
          <Option
            label={t("Open preview automatically when this action runs")}
            value={draft.autoOpenPreview}
            disabled={!preview}
            update={(on) => edit({ autoOpenPreview: on || undefined })}
          />
          {problem && <p role="alert">{problem}</p>}
        </div>
        <footer>
          {action && (
            <DialogButton variant="danger" onClick={() => remove(action)}>
              {t("Delete")}
            </DialogButton>
          )}
          <DialogButton onClick={close}>{t("Cancel")}</DialogButton>
          <DialogButton type="submit" variant="primary">
            {action ? t("Save changes") : t("Save action")}
          </DialogButton>
        </footer>
      </form>
    </Modal>
  );
}
