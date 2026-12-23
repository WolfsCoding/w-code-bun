import { useEffect, useState } from "react";
import { Gauge } from "lucide-react";
import type { Thread } from "../../../packages/protocol";
import { usePreferences } from "../settings/context";
import { upcoming } from "../usage/LimitsTab";
import { limitStop, resumeTime } from "./limitStop";

export function LimitNotice({
  thread,
  schedule,
  resume,
}: {
  thread: Thread;
  schedule: (resumeAtReset: boolean) => void;
  resume: () => void;
}) {
  const { timeFormat } = usePreferences();
  const [now, setNow] = useState(Date.now);
  const stop = limitStop(thread);
  const resetsAt = stop?.resetsAt;
  useEffect(() => {
    if (!resetsAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [resetsAt]);
  if (!stop) return null;
  const resumesAt = resumeTime(thread);
  const passed = !resetsAt || resetsAt <= now;
  const label = (time: number) => upcoming(time, now, timeFormat);
  return (
    <div role="status" className="row chat-limit">
      <Gauge />
      <span className="fill">
        {stop.window ? `Usage limit reached (${stop.window}).` : "Usage limit reached."}{" "}
        <small>
          {!resetsAt
            ? "Reset time unavailable; retry manually"
            : resumesAt
              ? "Resumes " + label(resumesAt)
              : (passed ? "Reset " : "Resets ") + label(resetsAt)}
        </small>
      </span>
      {resumesAt ? (
        <button onClick={() => schedule(false)}>Cancel auto-resume</button>
      ) : passed ? (
        <button onClick={resume}>Resume now</button>
      ) : (
        <button onClick={() => schedule(true)}>Resume at reset</button>
      )}
    </div>
  );
}
