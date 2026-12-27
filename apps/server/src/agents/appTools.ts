// Tool behavior and wording follow T3 Code's message, issues and environment toolkits. See NOTICE.md.
import * as Effect from "effect/Effect";
import { commandLayer } from "@w-code/forges/command";
import { IssueTrackers, issues as issueOperations } from "@w-code/issues";
import type { IssueProvider } from "@w-code/issues/provider";
import { sameIssue, type IssueLink, type IssueScope } from "@w-code/issues/types";
import { valuesOf, type McpServerEntry } from "@w-code/mcp";
import { projectKeys, type Preferences } from "@w-code/preferences";
import { maxSent, sendToUserName } from "@w-code/contracts/sent";
import type { ThreadEdits } from "../threads/threadEdits";
import { io, turnOperation } from "../threads/threadEffects";
import { agentTool, type AgentTool } from "./agentServer";
import { threadTool } from "./threadTool";

type Deps = {
  edits: Pick<ThreadEdits, "edit">;
  issues: (root: string, scope?: IssueScope) => Promise<IssueProvider>;
  servers: () => McpServerEntry[];
  preferences: (project: string | undefined) => Preferences;
};

const issuesField = {
  type: "array",
  items: { type: "string" },
  maxItems: 20,
  description: "Numbers, keys such as ENG-12, or URLs, of the repository you work in.",
} as const;
const names = ({ number, key, url }: IssueLink) => [`${number}`, `#${number}`, key, url];
const linkOf = ({ repository, host, number, key, title, url }: IssueLink): IssueLink => ({
  ...{ repository, number, title, url },
  ...(host && { host }),
  ...(key && { key }),
});

/** What an agent may know of the settings: how threads, Git and short texts work. */
const shared: (keyof Preferences)[] = [
  ...[...projectKeys].filter((key) => key !== "bindings"),
  ...(["followUpBehavior", "continueAfterRestart", "resumeAfterLimits", "snoozeAfterLimits"] as const),
  ...(["keepAwake", "agentFeedback", "gitFetchSeconds", "worktreeFolder"] as const),
];

export function appTools({ edits, issues, servers, preferences }: Deps): AgentTool[] {
  const edit = turnOperation("edit issue links", edits.edit);
  return [
    agentTool({
      name: sendToUserName,
      description:
        "Show the user a Markdown message in this thread, exactly as written, before your turn ends. Use it for content the user must read in full mid-turn, such as a draft, a code block, or what a question you are about to ask refers to. Don't repeat it in your reply.",
      effect: "read",
      always: true,
      fields: {
        message: { type: "string", maxLength: maxSent, description: "Markdown, shown as it is." },
      },
      required: ["message"],
      run: async ({ message }) => ({ sentMessage: message, message: "The user sees it in the thread." }),
    }),
    threadTool({
      name: "link_issues",
      description:
        "Link issues to this thread, so the user sees them on it. Link every issue you work on. One you create is linked already.",
      effect: "app",
      fields: { issues: issuesField },
      required: ["issues"],
      *run({ issues: wanted }, caller, signal) {
        const { scope } = yield* io("open the issue provider", () => issues(caller.root));
        const read = yield* Effect.forEach(
          wanted,
          (text) => {
            const number = Number(/(\d+)\/?$/.exec(text)?.[1]);
            return Effect.match(issueOperations.detail({ ...scope, number }), {
              onSuccess: (item) =>
                names(item).includes(text)
                  ? linkOf(item)
                  : { issue: text, reason: "This is no issue of the repository you work in." },
              onFailure: (error) => ({ issue: text, reason: error.message }),
            });
          },
          { concurrency: "unbounded" },
        ).pipe(
          Effect.provideService(IssueTrackers, {
            provider: (scope) => issues(caller.root, scope),
            sources: async () => [],
          }),
          Effect.provide(commandLayer),
        );
        const found = read.flatMap((item) => ("url" in item ? item : []));
        const failed = read.flatMap((item) => ("url" in item ? [] : item));
        if (found.length)
          yield* edit(
            caller.thread,
            ({ issues: before = [] }) => {
              const links = [...before];
              for (const issue of found)
                if (!links.some((link) => sameIssue(link, issue))) links.push(issue);
              return links.length > before.length ? { issues: links } : {};
            },
            signal,
          );
        return { linked: found.map((link) => link.url), ...(failed.length ? { failed } : {}) };
      },
    }),
    threadTool({
      name: "unlink_issues",
      description: "Take issues off this thread. The issues stay as they are.",
      effect: "app",
      fields: { issues: issuesField },
      required: ["issues"],
      *run({ issues: wanted }, caller, signal) {
        let gone: string[] = [];
        yield* edit(
          caller.thread,
          ({ issues: before = [] }) => {
            const drop = before.filter((link) =>
              names(link).some((name) => name && wanted.includes(name)),
            );
            gone = drop.map((link) => link.url);
            return drop.length ? { issues: before.filter((link) => !drop.includes(link)) } : {};
          },
          signal,
        );
        return { unlinked: gone };
      },
    }),
    agentTool({
      name: "read_mcp_servers",
      description:
        "List the MCP servers the user added in W Code for your project, with their state and tools. Values of variables and headers are left out. The user changes servers in Settings > Tools.",
      effect: "read",
      fields: {},
      run: async (_, caller) => ({
        servers: servers()
          .filter(({ project }) => project === undefined || project === caller.project)
          .map(({ name, project, enabled, signedIn, transport, statuses }) => ({
            name,
            enabled,
            ...(project ? { onlyThisProject: true } : {}),
            // Arguments and the path of an address can hold a key.
            ...(transport.type === "stdio"
              ? { command: transport.command, variables: valuesOf(transport).map(({ name }) => name) }
              : {
                  address: URL.parse(transport.url)?.origin,
                  headers: valuesOf(transport).map(({ name }) => name),
                  signedIn,
                }),
            statuses: statuses.map(({ time, ...status }) => ({
              ...status,
              time: new Date(time).toISOString(),
            })),
          })),
      }),
    }),
    agentTool({
      name: "read_settings",
      description:
        "Read the W Code settings that apply to your project: defaults of new threads, worktrees, commit and pull request texts, and when threads settle. The user changes them in Settings.",
      effect: "read",
      fields: {},
      async run(_, caller) {
        const all = preferences(caller.project);
        return Object.fromEntries(shared.map((key) => [key, all[key]]));
      },
    }),
  ];
}
