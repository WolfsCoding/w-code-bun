import { useEffect, useState } from "react";
import { Gauge } from "lucide-react";
import type { Thread } from "../../../packages/protocol";
import { usePreferences } from "../settings/context";
import { upcoming } from "../usage/LimitsTab";
import { Banner } from "./Banner";
import { limitStop, resumeTime } from "./limitStop";

export function LimitNotice({
  thread,
  patch,
  resume,
}: {
  thread: Thread;
  patch: (changes: Pick<Partial<Thread>, "resumeAtReset" | "snoozedUntil">) => void;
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
    <Banner
      tone="warning"
      className="chat-limit"
      icon={<Gauge />}
      title={stop.window ? `Usage limit reached (${stop.window})` : "Usage limit reached"}
      detail={
        !resetsAt
          ? "Reset time unavailable; retry manually"
          : resumesAt
            ? "Resumes " + label(resumesAt)
            : (passed ? "Reset " : "Resets ") + label(resetsAt)
      }
    >
      {resumesAt ? (
        <button onClick={() => patch({ resumeAtReset: false })}>Cancel auto-resume</button>
      ) : passed ? (
        <button onClick={resume}>Resume now</button>
      ) : (
        <button onClick={() => patch({ resumeAtReset: true })}>Resume at reset</button>
      )}
      {!passed &&
        !thread.side &&
        (thread.snoozedUntil === resetsAt ? (
          <button onClick={() => patch({ snoozedUntil: undefined })}>Wake now</button>
        ) : (
          <button onClick={() => patch({ snoozedUntil: resetsAt })}>Snooze until reset</button>
        ))}
    </Banner>
  );
}
