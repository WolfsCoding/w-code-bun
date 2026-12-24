// Follows T3 Code's ProjectScriptsControl: a button for the first action and a menu with all of them.
import { createElement, useState } from "react";
import {
  Bug,
  ChevronDown,
  ExternalLink,
  FlaskConical,
  Hammer,
  ListChecks,
  Play,
  Settings,
  Wrench,
} from "lucide-react";
import type { ProjectAction } from "../../../packages/protocol";
import type { ActionIcon } from "../../../packages/protocol/project";
import { ActionMenu } from "../ui/dialogs";
import { openPreview } from "./useActionRuns";

export const actionGlyphs = {
  play: Play,
  test: FlaskConical,
  lint: ListChecks,
  configure: Wrench,
  build: Hammer,
  debug: Bug,
} satisfies Record<ActionIcon, typeof Play>;

export function ActionButtons({
  actions,
  run,
  edit,
}: {
  actions: ProjectAction[];
  run: (action: ProjectAction) => void;
  /** Opens the project's settings, where its actions are edited. */
  edit: () => void;
}) {
  const [menu, open] = useState<{ anchor: HTMLElement; keyboard: boolean }>();
  const first = actions.at(0);
  if (!first)
    return (
      <button data-tip aria-label="Add project action" onClick={edit}>
        <Play />
      </button>
    );
  return (
    <>
      <button
        data-tip
        aria-label={"Run " + first.name}
        aria-keyshortcuts={first.shortcut?.replace("Ctrl", "Control")}
        onClick={() => run(first)}
      >
        {createElement(actionGlyphs[first.icon])}
      </button>
      <button
        data-tip
        aria-label="Project actions"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(e) => open(menu ? undefined : { anchor: e.currentTarget, keyboard: e.detail === 0 })}
      >
        <ChevronDown />
      </button>
      {menu && (
        <ActionMenu
          {...menu}
          label="Project actions"
          align="end"
          onClose={() => open(undefined)}
          items={[
            ...actions.map((action) => ({
              label: action.name,
              icon: createElement(actionGlyphs[action.icon]),
              hint: action.shortcut,
              action: () => run(action),
            })),
            ...actions.flatMap(({ name, previewUrl }, index) =>
              previewUrl
                ? {
                    label: `Open preview of ${name}`,
                    icon: <ExternalLink />,
                    separatorBefore: index === actions.findIndex((action) => action.previewUrl),
                    action: () => void openPreview(previewUrl),
                  }
                : [],
            ),
            { label: "Edit actions…", icon: <Settings />, separatorBefore: true, action: edit },
          ]}
        />
      )}
    </>
  );
}
