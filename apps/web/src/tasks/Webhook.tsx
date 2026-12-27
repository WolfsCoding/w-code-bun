// Follows the webhook field of T3 Code's ScheduledTasksSettings.
import { useEffect, useState } from "react";
import type { TaskWebhook } from "@w-code/tasks";
import { ConfirmDialog } from "../ui/dialogs";
import { t } from "../i18n";
import { TextField } from "../ui/TextField";

export type ReadWebhook = (replace?: boolean) => Promise<TaskWebhook>;

/** The address of a saved webhook, with what copies it and what replaces its secret. */
export function WebhookAddress({ read }: { read: ReadWebhook }) {
  const [webhook, show] = useState<TaskWebhook>();
  const [note, setNote] = useState("");
  const [replacing, confirm] = useState(false);
  useEffect(() => {
    let live = true;
    read().then(
      (next) => live && show(next),
      (error) => live && setNote(error.message),
    );
    return () => {
      live = false;
    };
    // The address only changes through the button below.
  }, []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(webhook!.url);
      setNote(t("Copied."));
    } catch {
      setNote("W Code could not copy the address.");
    }
  }
  return (
    <>
      <div className="st-address">
        <TextField
          readOnly
          aria-label={t("Webhook URL")}
          value={webhook?.url ?? ""}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button type="button" className="pref-action" disabled={!webhook} onClick={copy}>
          {t("Copy")}
        </button>
        <button type="button" className="pref-action" disabled={!webhook} onClick={() => confirm(true)}>
          {t("Rotate")}
        </button>
      </div>
      <p className="st-note" role="status">
        {[webhook?.note, note].filter(Boolean).join(" ")}
      </p>
      {replacing && (
        <ConfirmDialog
          close={() => confirm(false)}
          dialog={{
            title: t("Rotate this webhook URL?"),
            description: "The current URL stops working. Every sender needs the new one.",
            confirmLabel: t("Rotate URL"),
            destructive: true,
            async onConfirm() {
              show(await read(true));
              setNote("The old URL no longer works.");
            },
          }}
        />
      )}
    </>
  );
}
