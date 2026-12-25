import { useEffect, useState } from "react";
import type { ToolApproval } from "../../../packages/protocol";
import { call } from "../app/api";
import type { ProjectActions } from "../app/workspace";
import { t } from "../i18n";
import { Group } from "./Controls";

/** The tools of W Code that agents use unasked, each with a way to take it back. */
export function ToolApprovals({ projects }: { projects: ProjectActions }) {
  const [approvals, setApprovals] = useState<ToolApproval[]>([]);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    let active = true;
    call("toolApprovals").then(
      (list) => active && setApprovals(list),
      (error: Error) => active && setFailure(error.message),
    );
    return () => {
      active = false;
    };
  }, []);
  const revoke = (approval?: ToolApproval) =>
    call("revokeToolApproval", approval).then(setApprovals, (error: Error) => setFailure(error.message));
  const known = [...projects.list, ...projects.archived];
  const name = (project: string) =>
    known.find((item) => item.id === project)?.name ?? t("{project} (not in your list)", { project });
  return (
    <Group
      title={t("Tools you always allow")}
      action={
        approvals.length > 1 && (
          <button className="pref-action" onClick={() => void revoke()}>
            {t("Ask for all again")}
          </button>
        )
      }
    >
      {failure && <p role="alert">{failure}</p>}
      {approvals.map((approval) => {
        const { project, tool, outside } = approval;
        return (
          <div key={[project, tool, outside].join()} className="pref-row">
            <div className="mcp-server">
              <h3>
                {tool}
                <small>{name(project)}</small>
              </h3>
              <p>
                {outside
                  ? t("Calls that reach other folders or other people.")
                  : t("Calls that stay in W Code and the thread's own folder.")}
              </p>
            </div>
            <div className="pref-control">
              <button
                className="pref-action"
                aria-label={t("Ask again for {tool} in {project}", { tool, project: name(project) })}
                onClick={() => void revoke(approval)}
              >
                {t("Ask again")}
              </button>
            </div>
          </div>
        );
      })}
      {!approvals.length && (
        <p className="mcp-found">
          {t(
            "None. When an agent asks for one of W Code's own tools, “Always allow in this project” adds it here.",
          )}
        </p>
      )}
    </Group>
  );
}
