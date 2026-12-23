/** The state of a run on the services that describe checks the way GitHub does. */
export function runState(status?: string | null, conclusion?: string | null) {
  if (status === "failing") return "FAILURE";
  if (status !== "completed") return "PENDING";
  switch (conclusion) {
    case "success":
      return "SUCCESS";
    case "skipped":
      return "SKIPPED";
    case "neutral":
    case "stale":
      return "NEUTRAL";
    case "cancelled":
      return "CANCELLED";
    default:
      return "FAILURE";
  }
}

/** One state for all runs of a commit. */
export function together(states: string[]) {
  if (!states.length) return null;
  if (states.includes("FAILURE") || states.includes("CANCELLED")) return "FAILURE";
  return states.includes("PENDING") ? "PENDING" : "SUCCESS";
}

/** Only web addresses become links. */
export const webUrl = (url?: string | null) =>
  url && URL.canParse(url) && /^https?:/.test(new URL(url).href) ? url : undefined;
