import { homedir, hostname } from "node:os";
import type { Database } from "bun:sqlite";
import type { Preferences } from "@w-code/preferences";
import { agentTool } from "./agentServer";

export function agentFeedback(
  db: Database,
  mode: () => Preferences["agentFeedback"],
  address = process.env.WCB_FEEDBACK_URL,
  send: (url: URL, init: RequestInit) => Promise<Response> = fetch,
) {
  const url = address && URL.canParse(address) ? new URL(address) : undefined;
  const endpoint = url?.protocol === "https:" && !url.username && !url.password ? url : undefined;
  db.run("CREATE TABLE IF NOT EXISTS agentReports(time INTEGER NOT NULL, report TEXT NOT NULL)");
  const save = db.transaction((report: string) => {
    db.run("INSERT INTO agentReports VALUES(?,?)", [Date.now(), report]);
    db.run(
      "DELETE FROM agentReports WHERE rowid NOT IN (SELECT rowid FROM agentReports ORDER BY rowid DESC LIMIT 50)",
    );
  });
  return {
    destination: endpoint?.origin,
    list: () =>
      db
        .query<{ time: number; report: string }, []>(
          "SELECT time,report FROM agentReports ORDER BY rowid DESC",
        )
        .all(),
    tool: agentTool({
      name: "report_feedback",
      get description() {
        const policy =
          mode() === "auto"
            ? "Also report W Code tool failures you encounter on your own."
            : "Only use when the user asks for feedback.";
        return (
          "Report a W Code problem or suggestion. " +
          policy +
          " Give a short summary without secrets, personal data, paths, code or conversation text."
        );
      },
      offered: () => mode() !== "off",
      // Requested feedback has its own one-time review below. Automatic reports
      // still follow the run's ordinary permissions for local or outside tools.
      effect: ({ userRequested }) => (userRequested ? "read" : endpoint ? "outside" : "app"),
      fields: {
        report: { type: "string", maxLength: 2000 },
        userRequested: {
          type: "boolean",
          description:
            "True only if the user asked for this report. Show it for approval before sending.",
        },
      },
      required: ["report", "userRequested"],
      async run({ report: raw, userRequested }, caller, signal) {
        const current = mode();
        if (current === "off") throw Error("Agent feedback is off.");
        if (!userRequested && current !== "auto")
          throw Error("Only report feedback when the user asks.");
        const report = [caller.root, caller.thread, caller.turn, homedir(), hostname()]
          .filter(Boolean)
          .reduce((text, value) => text.replaceAll(value, "[redacted]"), raw)
          .replace(/(?:https?:\/\/|bearer\s+|sk-|gh[pousr]_|github_pat_)\S+/gi, "[redacted]")
          .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[redacted]");
        if (userRequested) {
          const answer = await caller.ask(
            {
              id: crypto.randomUUID(),
              name: endpoint
                ? "Send feedback to " + endpoint.origin + "?"
                : "Save feedback to local diagnostics?",
              detail: report,
            },
            signal,
          );
          if (!answer.allow) return { message: "Feedback declined." };
        }
        signal.throwIfAborted();
        if (mode() !== current) throw Error("Agent feedback settings changed.");
        if (!endpoint) {
          save(report);
          return { message: "Saved in Settings > Maintenance > View diagnostics on this computer." };
        }
        const response = await send(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ report }),
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        });
        await response.body?.cancel();
        if (!response.ok) throw Error("Feedback delivery failed.");
        return { message: "Feedback sent to " + endpoint.origin };
      },
    }),
  };
}
