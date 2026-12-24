import { Eye } from "lucide-react";
import type { Thread } from "../../../packages/protocol";
import { samePull } from "../../../packages/pulls/model";
import { Banner } from "./Banner";

/** The pull requests whose news continue this thread. */
export function Watching({ t, stop }: { t: Thread; stop: () => void }) {
  if (!t.watching?.length) return null;
  const titles = t.watching.map((watch) => {
    const link = t.pullRequests?.find((pull) => samePull(pull, watch));
    return "#" + watch.number + (link ? " " + link.title : "");
  });
  return (
    <Banner
      className="chat-watching"
      icon={<Eye />}
      title={
        <span data-tip="This thread continues when checks finish, someone comments or it is merged.">
          Watching {titles.join(", ")}
        </span>
      }
    >
      <button onClick={stop}>Stop watching</button>
    </Banner>
  );
}
