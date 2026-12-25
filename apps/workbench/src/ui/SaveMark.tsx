import { useRef, useState } from "react";
import { Check } from "@w-code/icons";
import { t } from "../i18n";
import { Button } from "./Button";
import "./controls.css";

type Save = () => void | Promise<unknown>;
/** Runs the saves of a field, and says after its title how the last one went. After T3 Code's SaveFeedback. */
export function useSaveMark() {
  const latest = useRef(0);
  const [status, setStatus] = useState<"saving" | "saved" | "failed">();
  const [last, setLast] = useState<Save>();
  function save(work: Save) {
    const attempt = ++latest.current;
    const show = (next: typeof status) => {
      if (latest.current === attempt) setStatus(next);
    };
    setLast(() => work);
    const done = work();
    if (!done) return show(undefined);
    show("saving");
    done.then(
      () => {
        show("saved");
        setTimeout(() => show(undefined), 2000);
      },
      () => show("failed"),
    );
  }
  const mark = (
    <span className="wc-save" data-status={status}>
      <span>
        <span role="status">
          {status === "saving" && <span aria-hidden="true">{t("Saving…")}</span>}
          {status === "saved" && (
            <>
              <Check />
              {t("Saved")}
            </>
          )}
          {status === "failed" && t("Not saved")}
        </span>
        {status === "failed" && last && (
          <Button size="micro" variant="outline" onClick={() => save(last)}>
            {t("Try again")}
          </Button>
        )}
      </span>
    </span>
  );
  return { save, mark };
}
