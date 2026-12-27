// Follows T3 Code's ProjectActionsSettings and ProjectActionsList.
import { createElement, useState, type ReactNode } from "react";
import { ChevronDown, Plus, Settings } from "@w-code/icons";
import type { ProjectAction } from "@w-code/contracts";
import { configFile, type ProjectConfig } from "@w-code/contracts/project";
import { actionGlyphs } from "../projects/ActionButtons";
import { ActionEditor } from "../projects/ActionEditor";
import { saveAction } from "../projects/model";
import { ActionMenu, Palette, type WorkbenchDialog } from "../ui/dialogs";
import { Keys } from "../ui/Keys";
import { Group, Row } from "./Controls";

export const actionCount = (actions: readonly ProjectAction[]) =>
  `${actions.length} item${actions.length === 1 ? "" : "s"}`;

/** The actions of a `w.json` that `actions` does not hold yet, under their name or command. */
const importable = (config: ProjectConfig | undefined, actions: readonly ProjectAction[]) =>
  (config?.actions ?? []).filter(
    ({ name, command }) =>
      !actions.some(
        (item) => item.command === command || item.name.toLowerCase() === name.toLowerCase(),
      ),
  );

function ImportMenu({ found, add }: { found: ProjectAction[]; add: (action: ProjectAction) => void }) {
  const [anchor, open] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => open(anchor ? null : e.currentTarget)}
      >
        Import scripts
        <ChevronDown />
      </button>
      {anchor && (
        <ActionMenu
          anchor={anchor}
          align="end"
          label="Import scripts"
          className="pj-import"
          header={
            <>
              <h4>{`Import from ${configFile}`}</h4>
              <p>Add actions declared by this checkout without editing them first.</p>
              <div role="separator" />
            </>
          }
          items={found.map((action) => ({
            label: action.name,
            hint: action.command,
            icon: createElement(actionGlyphs[action.icon]),
            action: () => add(action),
          }))}
          onClose={() => open(null)}
        />
      )}
    </>
  );
}

function ActionRow({ action, edit }: { action: ProjectAction; edit: () => void }) {
  const { name, command, icon, shortcut, runOnWorktreeCreate, runOnSettle, previewUrl } = action;
  return (
    <div className="pref-row pj-line">
      <div>
        <h3>
          {createElement(actionGlyphs[icon])}
          <span className="clip">{name}</span>
          {runOnWorktreeCreate && <small className="pj-tag">setup</small>}
          {runOnSettle && <small className="pj-tag">on settle</small>}
          {previewUrl && <small className="pj-tag pj-wide">preview</small>}
        </h3>
        <p className="clip">
          <code>{command}</code>
        </p>
      </div>
      <div className="pref-control">
        {shortcut && <Keys keys={shortcut} />}
        <button className="pj-edit" aria-label={`Edit ${name}`} onClick={edit}>
          <Settings />
        </button>
      </div>
    </div>
  );
}

type Props = {
  title: string;
  description?: string;
  /** What an added action does. */
  hint: string;
  actions: ProjectAction[];
  /** The checkouts have different actions. */
  mixed?: boolean;
  /** Changes the actions of everything the settings are for. */
  change: (edit: (actions: ProjectAction[]) => ProjectAction[]) => void;
  reset?: () => void;
  mark?: ReactNode;
  /** What the project's `w.json` holds. */
  config?: ProjectConfig;
};
export function Actions({ title, description, hint, actions, mixed, change, config, ...row }: Props) {
  const [editing, edit] = useState<{ action?: ProjectAction }>();
  const [question, ask] = useState<WorkbenchDialog>();
  const found = importable(config, actions);
  function remove(action: ProjectAction) {
    ask({
      title: `Delete action “${action.name}”?`,
      description: "This action cannot be undone.",
      confirmLabel: "Delete action",
      destructive: true,
      onConfirm() {
        edit(undefined);
        change((saved) => saved.filter((item) => item.id !== action.id));
      },
    });
  }
  return (
    <Group
      {...{ title, description }}
      action={
        found.length > 0 && (
          <ImportMenu
            found={found}
            add={({ allowed: _, ...shared }) => {
              const action = { ...shared, id: crypto.randomUUID() };
              change((saved) => [...saved, action]);
            }}
          />
        )
      }
    >
      {mixed ? (
        <div className="pref-row">
          <div>
            <h3>Different actions across checkouts</h3>
            <p>
              Narrow the selection above to one checkout to edit its list. Adding an action here adds it
              to every selected checkout.
            </p>
          </div>
        </div>
      ) : actions.length ? (
        actions.map((action) => (
          <ActionRow key={action.id} action={action} edit={() => edit({ action })} />
        ))
      ) : (
        <p className="pref-row pj-line">No actions configured.</p>
      )}
      <Row
        {...row}
        id="project-actions"
        icon={<Plus />}
        title="Add action"
        description={hint}
        resetTip="Reset to inherited value"
      >
        <button className="pref-action" onClick={() => edit({})}>
          <Plus />
          Add
        </button>
      </Row>
      {config?.problem && (
        <div className="pref-row pj-invalid">
          <div>
            <h3>{`${configFile} is invalid`}</h3>
            <p>
              {`A ${configFile} exists in this checkout but fails to parse, so every action and icon it declares is ignored. Check the JSON syntax and icon values.`}
            </p>
            <p>{config.problem}</p>
          </div>
        </div>
      )}
      {editing && (
        <ActionEditor
          action={editing.action}
          saved={actions}
          save={(action) => change((saved) => saveAction(saved, action))}
          remove={remove}
          close={() => edit(undefined)}
        />
      )}
      {question && <Palette dialog={question} close={() => ask(undefined)} />}
    </Group>
  );
}
