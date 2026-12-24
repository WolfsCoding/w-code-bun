import type { Thread } from "../../../../packages/protocol";
import { sentHere } from "../rewind";
import { projectPath } from "./paths";

/** The last finished turn of this thread that changed a file, by its path in the project. */
export function lastChange(thread: Thread, path: string, root: string) {
  const windows = root.includes("\\");
  const key = (name = "") => (windows ? name.toLowerCase() : name);
  return thread.messages.findLast(
    (message) =>
      message.finishedAt &&
      sentHere(thread, message) &&
      message.steps?.some(
        ({ status, changes }) =>
          status === "completed" &&
          changes?.some((change) => key(projectPath(change.path, root)) === key(path)),
      ),
  )?.turnId;
}
