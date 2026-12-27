import { useEffect, useRef, useState } from "react";
import type { UpdateState } from "@w-code/contracts/update";
import { call } from "../app/api";
import "./update.css";

/** Follows the app's updater. The host has no way to push, so the page asks. */
export function useUpdate(every: number) {
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [error, setError] = useState("");
  const active = useRef(true);
  const read = () =>
    call("updateState").then(
      (next) => active.current && setUpdate(next),
      // The app is restarting or another call reports the fault.
      () => {},
    );
  useEffect(() => {
    if (!every) return;
    active.current = true;
    void read();
    const timer = setInterval(read, every);
    addEventListener("focus", read);
    return () => {
      active.current = false;
      clearInterval(timer);
      removeEventListener("focus", read);
    };
  }, [every]);
  function act(method: "checkForUpdate" | "downloadUpdate" | "installUpdate") {
    setError("");
    const done = call(method).catch((e) => setError(e instanceof Error ? e.message : String(e)));
    void read();
    void done.then(read);
  }
  return { update, error: error || update?.error, act, read };
}

export const waiting = (running: number) =>
  running === 1
    ? `${running} agent is working. The update waits until it is done.`
    : `${running} agents are working. The update waits until they are done.`;

/** Tells the user that a new version is there. It never covers a dialog and asks once per version. */
export function UpdateNotice() {
  const { update, error, act } = useUpdate(20_000);
  const [later, setLater] = useState<string>();
  if (!update?.next || later === update.next || !["ready", "installing"].includes(update.phase))
    return null;
  return (
    <section className="popup update-notice" aria-label="Update">
      <strong>{`W Code Bun ${update.next} is ready`}</strong>
      <p role="status">
        {error ||
          (update.running
            ? waiting(update.running)
            : "It installs when you restart the app. Open terminals end then.")}
      </p>
      <div className="row">
        <button onClick={() => setLater(update.next)}>Later</button>
        <button
          className="primary"
          disabled={!!update.running || update.phase === "installing"}
          onClick={() => act("installUpdate")}
        >
          {update.phase === "installing" ? "Restarting…" : "Restart now"}
        </button>
      </div>
    </section>
  );
}
