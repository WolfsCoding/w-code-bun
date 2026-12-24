// Follows the deliveries dialog of T3 Code's ScheduledTasksSettings.
import { useEffect, useState, type ReactNode } from "react";
import type { WebhookDelivery, WebhookDetails } from "../../../packages/tasks";
import { call } from "../app/api";
import { t } from "../i18n";
import { Modal } from "../ui/dialogs";
import { deliveryLabels } from "./model";

type Props = {
  task: { id: string; name: string };
  /** Changes whenever the host's tasks or their runs changed. */
  version: number;
  when: (time: number) => string;
  /** Shows a thread. Undefined when it is gone. */
  opener: (thread: string) => (() => void) | undefined;
  close: () => void;
};
/** The latest requests to the webhook of a task, and what became of each. */
export function Deliveries({ task, version, when, opener, close }: Props) {
  const [list, setList] = useState<WebhookDelivery[]>();
  const [shown, show] = useState<WebhookDetails>();
  const [failure, setFailure] = useState("");
  const fail = (error: unknown) => setFailure(error instanceof Error ? t(error.message) : String(error));
  useEffect(() => {
    let live = true;
    call("webhookDeliveries", task.id).then((next) => live && setList(next), fail);
    return () => {
      live = false;
    };
  }, [task.id, version]);
  const title = t("Requests to “{name}”", { name: task.name });
  const thread = shown?.thread && opener(shown.thread);
  return (
    <Modal label={title} className="wc-confirm pj-action st-dialog" close={close}>
      <div className="wc-confirm-copy">
        <h2>{title}</h2>
        <p>
          {t("The latest requests to its webhook URL. Credentials in headers and the query are hidden.")}
        </p>
      </div>
      <div className="pj-picker-body">
        {failure && <p role="alert">{failure}</p>}
        {shown ? (
          <>
            <p className="st-sent" data-outcome={shown.outcome}>
              <strong>{t(deliveryLabels[shown.outcome])}</strong> {when(shown.received)}
            </p>
            <Part title={t("Answer")}>{t(shown.message)}</Part>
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
      <div className="wc-confirm-actions">
        {shown && (
          <button type="button" onClick={() => show(undefined)}>
            {t("Back")}
          </button>
        )}
        {thread && (
          <button type="button" onClick={thread}>
            {t("Open thread")}
          </button>
        )}
        <button type="button" className="wc-primary" onClick={close}>
          {t("Done")}
        </button>
      </div>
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
