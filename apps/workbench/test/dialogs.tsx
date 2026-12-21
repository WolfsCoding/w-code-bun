import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ActionMenu, ConfirmDialog, Popover } from "../dialogs";

function Harness() {
  const [anchor, open] = useState<HTMLButtonElement>();
  const [question, ask] = useState<string>();
  const [form, openForm] = useState<HTMLButtonElement>();
  const close = () => open(undefined);
  return (
    <div className="workbench" data-theme="midnight">
      <button style={{ position: "fixed", right: 0, bottom: 0 }} onClick={(e) => open(e.currentTarget)}>
        Thread
      </button>
      {anchor && (
        <ActionMenu
          anchor={anchor}
          label="Actions"
          items={[
            { label: "Unavailable", disabled: true },
            { label: "Pinned", checked: true, action: () => ask("Unpin") },
            {
              label: "Copy",
              separatorBefore: true,
              children: [
                { label: "Unavailable copy", disabled: true },
                ["Path", () => ask("Replace")],
                ["Branch", () => ask("Copy")],
              ],
            },
          ]}
          onClose={close}
        />
      )}
      {question && (
        <ConfirmDialog
          dialog={{
            title: question + "?",
            description: "Check this action.",
            confirmLabel: question,
            destructive: question === "Replace",
            initialFocus: "confirm",
            onConfirm: () => ask(undefined),
          }}
          close={() => ask(undefined)}
        />
      )}
      <button onClick={(e) => openForm(e.currentTarget)}>Settings</button>
      {form && (
        <Popover anchor={form} label="Settings" onClose={() => openForm(undefined)}>
          <input aria-label="Name" />
        </Popover>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Harness />);
