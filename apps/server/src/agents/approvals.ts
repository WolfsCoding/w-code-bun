import type { Database } from "bun:sqlite";
import type { AgentRequest, RunAccess } from "@w-code/agents";
import type { ToolApproval } from "@w-code/contracts";

/** The approvals that outlive their request. */
export type Remembered = {
  covers: (request: AgentRequest) => boolean;
  keep: (request: AgentRequest, scope: "session" | "project") => void;
};

/**
 * What the user allowed for longer than one request: for a thread until the app closes, and W Code's
 * own tools for a project until it is taken back in Settings.
 */
export function approvals(db: Database) {
  db.run(`CREATE TABLE IF NOT EXISTS toolApprovals(
    project TEXT NOT NULL, tool TEXT NOT NULL, outside INTEGER NOT NULL, time INTEGER NOT NULL,
    PRIMARY KEY(project,tool,outside))`);
  const find = db.query("SELECT 1 FROM toolApprovals WHERE project=? AND tool=? AND outside=?");
  const save = db.query("INSERT OR REPLACE INTO toolApprovals VALUES (?,?,?,?)");
  const drop = db.query("DELETE FROM toolApprovals WHERE project=? AND tool=? AND outside=?");
  const rows = db.query<{ project: string; tool: string; outside: number; time: number }, []>(
    "SELECT * FROM toolApprovals ORDER BY tool,project,outside",
  );
  const sessions = new Map<string, { access: RunAccess; root: string; grants: Set<string> }>();
  const list = (): ToolApproval[] => rows.all().map((row) => ({ ...row, outside: !!row.outside }));
  return {
    /** The approvals that count for a turn. Another mode, another folder or a fresh session starts anew. */
    forTurn(thread: string, access: RunAccess, root: string, fresh = false): Remembered {
      let session = sessions.get(thread);
      if (!session || session.access !== access || session.root !== root || fresh)
        sessions.set(thread, (session = { access, root, grants: new Set() }));
      const { grants } = session;
      return {
        covers: ({ grant, project }) =>
          (grant !== undefined && grants.has(grant)) ||
          (!!project && !!find.get(project.id, project.tool, Number(project.outside))),
        keep({ grant, project }, scope) {
          if (scope === "session" && grant !== undefined) grants.add(grant);
          if (scope === "project" && project)
            save.run(project.id, project.tool, Number(project.outside), Date.now());
        },
      };
    },
    forget: (thread: string) => void sessions.delete(thread),
    list,
    /** Takes one project approval back, or all of them. */
    revoke(approval?: ToolApproval) {
      if (approval) drop.run(approval.project, approval.tool, Number(approval.outside));
      else db.run("DELETE FROM toolApprovals");
      return list();
    },
  };
}
