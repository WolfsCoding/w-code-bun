import { useEffect, useState } from "react";
import { RefreshCw } from "@w-code/icons";
import type { CleanupReport } from "@w-code/contracts/worktree";
import { call } from "../app/api";
import { Group, Row } from "./Controls";

const nameOf = (item: { root: string; branch: string }) =>
  item.branch || item.root.split(/[\\/]/).pop()!;

/** Runs the cleanup rules now, and says what they removed and why they kept the rest. */
export function CleanupResult() {
  const [report, setReport] = useState<CleanupReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load(run: boolean) {
    setBusy(run);
    setError("");
    try {
      setReport(await call("cleanWorktrees", run));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => void load(false), []);
  const { removed = [], kept = [] } = report ?? {};
  return (
    <Group title="Worktree cleanup">
      <Row
        id="worktree-cleanup-now"
        title={
          report
            ? `${removed.length} removed, ${kept.length} kept`
            : "No cleanup has run since W Code started"
        }
        description={
          error ||
          (removed.length
            ? "Removed " + removed.map(nameOf).join(", ") + ". Their threads can bring them back."
            : "Uses the cleanup rules in Worktrees settings for each project.")
        }
        below={
          !!kept.length && (
            <ul className="pref-kept">
              {kept.map((item) => (
                <li key={item.root} data-tip={item.root}>
                  <code>{nameOf(item)}</code> {item.reason}
                </li>
              ))}
            </ul>
          )
        }
      >
        <button className="pref-action" disabled={busy} onClick={() => load(true)}>
          <RefreshCw className={busy ? "spin" : ""} />
          Clean up now
        </button>
      </Row>
    </Group>
  );
}
