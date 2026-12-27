// Follows the deliveries dialog of T3 Code's ScheduledTasksSettings.
import { useEffect, useState, type ReactNode } from "react";
import type { WebhookDelivery, WebhookDetails } from "@w-code/tasks";
import { onMachine } from "./taskMachines";
import { t } from "../i18n";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { deliveryLabels } from "./model";

type Props = {
  machine?: string;
  task: { id: string; name: string };
  /** Changes whenever the host's tasks or their runs changed. */
  version: number;
  when: (time: number) => string;
  /** Shows a thread. Undefined when it is gone. */
  opener: (thread: string) => (() => void) | undefined;
  close: () => void;
};
/** The latest requests to the webhook of a task, and what became of each. */
export function Deliveries({ task, version, when, opener, close, machine }: Props) {
  const call = onMachine(machine);
  const [refresh, reload] = useState(0);
  const [list, setList] = useState<WebhookDelivery[]>();
  const [shown, show] = useState<WebhookDetails>();
  const [failure, setFailure] = useState("");
  const fail = (error: unknown) => setFailure(error instanceof Error ? t(error.message) : String(error));
  useEffect(() => {
    let live = true;
    setFailure("");
    call("webhookDeliveries", task.id).then(
      (next) => {
        if (live) setList(next);
      },
      (error) => {
        if (live) fail(error);
      },
    );
    if (shown)
      call("webhookDelivery", shown.id).then(
        (next) => {
          if (live) show(next);
        },
        (error) => {
          if (live) fail(error);
        },
      );
    return () => {
      live = false;
    };
  }, [task.id, version, refresh, shown?.id]);
  const title = t("Deliveries · {name}", { name: task.name });
  const thread = shown?.thread && opener(shown.thread);
  return (
    <Modal label={title} className="wc-confirm pj-action st-dialog" close={close}>
      <div className="wc-confirm-copy">
        <h2>{title}</h2>
        <p>{t("Recent requests to this task's webhook URL.")}</p>
      </div>
      <div className="pj-picker-body">
        {!list && !failure && <p role="status">{t("Loading deliveries…")}</p>}
        {failure && <p role="alert">{failure}</p>}
        {shown ? (
          <>
            <p className="st-sent" data-outcome={shown.outcome}>
              <strong>{t(deliveryLabels[shown.outcome])}</strong> {when(shown.received)}
            </p>
            <Part title={t("Answer")}>{t(shown.message)}</Part>
            {shown.signatureVerified && <p className="st-note">{t("Signature verified")}</p>}
            {shown.promptPreview && (
              <Part title={shown.promptSent ? t("Prompt sent to the agent") : t("Prompt preview")}>
                {shown.promptPreview}
              </Part>
            )}
            {!!shown.emptyFields?.length && (
              <Part title={t("Empty placeholders")}>
                {shown.emptyFields.map((key) => "{{" + key + "}}").join(", ")}
              </Part>
            )}
            <Part title={t("Headers")}>
              {shown.headers.map(([name, value]) => name + ": " + value).join("\n")}
            </Part>
            {shown.query && <Part title={t("Query")}>{shown.query}</Part>}
            <Part title={size(shown.body) < shown.bytes ? t("Body (shortened)") : t("Body")}>
              {shown.body || t("(empty)")}
            </Part>
          </>
        ) : list?.length ? (
          <ul className="st-requests" aria-label={title}>
            {list.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="st-sent"
                  data-outcome={item.outcome}
                  onClick={() => call("webhookDelivery", item.id).then(show, fail)}
                >
                  <strong>{t(deliveryLabels[item.outcome])}</strong>
                  <span>{when(item.received)}</span>
                  {item.outcome !== "accepted" && <span className="clip">{t(item.message)}</span>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          list && <p className="st-note">{t("No requests yet.")}</p>
        )}
      </div>
      <DialogActions>
        {shown && <DialogButton onClick={() => show(undefined)}>{t("Back")}</DialogButton>}
        {!shown && <DialogButton onClick={() => reload((v) => v + 1)}>{t("Refresh")}</DialogButton>}
        {thread && <DialogButton onClick={thread}>{t("Open thread")}</DialogButton>}
        <DialogButton variant="primary" onClick={close}>
          {t("Done")}
        </DialogButton>
      </DialogActions>
    </Modal>
  );
}
const size = (text: string) => new TextEncoder().encode(text).length;
function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="st-field">
      <span className="pj-picker-label">{title}</span>
      <pre className="st-part">{children}</pre>
    </div>
  );
}
