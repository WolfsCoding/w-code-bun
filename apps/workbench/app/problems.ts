import { describeError } from "../../../packages/diagnostics";
import { call } from "./api";

/** Notes errors nothing else caught in the app's own log, for the report in Settings. */
export function noteProblems() {
  const note = (error: unknown) => {
    // The browser's own notices, such as a skipped resize, come without an error.
    if (error) void call("pageError", describeError(error)).catch(() => {});
  };
  window.addEventListener("error", (event) => note(event.error));
  window.addEventListener("unhandledrejection", (event) => note(event.reason));
}
