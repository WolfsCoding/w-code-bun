import { memo, useMemo } from "react";
import type { Thread } from "@w-code/contracts";
import { textLocale } from "../i18n";
import { activity, sameActivity } from "./activity";

const messages = (count: number) => (count || "No") + (count === 1 ? " message" : " messages");

type Props = { threads: Thread[]; today: number; locale: string };

export function ActivityGraph({ threads, now }: { threads: Thread[]; now: number }) {
  const today = new Date(now).setHours(0, 0, 0, 0);
  return <Graph {...{ threads, today }} locale={textLocale()} />;
}

const Graph = memo(
  function Graph({ threads, today, locale }: Props) {
    const { total, used, span, weeks } = useMemo(() => activity(threads, today), [threads, today]);
    if (!total) return null;
    const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
    const month = new Intl.DateTimeFormat(locale, { month: "short" });
    return (
      <section className="tb-activity" aria-label="Activity">
        <header>
          Activity
          <small>
            {used} {used === 1 ? "Thread" : "Threads"} · {span} {span === 1 ? "week" : "weeks"}
          </small>
        </header>
        <div className="tb-weeks" role="img" aria-label={messages(total) + " in the past year"}>
          {weeks.map((week, index) => {
            const first = week.find(({ date }) => date.getDate() === 1);
            return (
              <div key={week[0].date.getTime()}>
                {/* The newest weeks have no room for a name. */}
                <small>{first && index > 1 && month.format(first.date)}</small>
                {week.map(({ date, count, level }) => (
                  <span
                    key={date.getTime()}
                    data-level={level}
                    data-tip={messages(count) + " on " + day.format(date)}
                  />
                ))}
              </div>
            );
          })}
        </div>
        <div className="tb-scale" aria-hidden>
          Less
          {[0, 1, 2, 3, 4].map((level) => (
            <i key={level} data-level={level} />
          ))}
          More
        </div>
      </section>
    );
  },
  (a, b) => a.today === b.today && a.locale === b.locale && sameActivity(a.threads, b.threads),
);
