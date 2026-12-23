import type { Database } from "bun:sqlite";
import type { AgentEvent } from "../agents";
import type { ServersForTurn } from "../agents/mcp";
import { subagentTracker } from "../agents/subagents";
import type { AgentLink, Thread } from "../protocol";
import { agentServer, type AgentTool, type Caller } from "./agentServer";
import { agentThreads, type Outcome } from "./agentThreads";
import { agentTools } from "./agentTools";
import { requestSecret } from "./secretTool";

type ToolDeps = Parameters<typeof agentTools>[0];
type Deps = Omit<ToolDeps, "threads" | "link"> &
  Omit<Parameters<typeof agentThreads>[1], "threads" | "running"> & {
    /** Values the user gave to agents, which no conversation may show. */
    secrets: () => string[];
  };

/** What agents can do in the app: the tools a run gets, and the threads and changes they lead to. */
export function agentApp(db: Database, deps: Deps, tools: AgentTool[] = []) {
  const server = agentServer();
  const threads = agentThreads(db, {
    ...deps,
    threads: deps.read,
    running: (thread) => deps.activity(thread) !== "idle",
  });
  let links: AgentLink[] = [];
  let projectsChanged = 0;
  const listChanged = () => void (projectsChanged = threads.changed());
  server.register(
    ...agentTools({
      ...deps,
      threads,
      addProject(path) {
        const project = deps.addProject(path);
        listChanged();
        return project;
      },
      updateProject(id, patch) {
        const project = deps.updateProject(id, patch);
        listChanged();
        return project;
      },
      link(link) {
        links.push(link);
        threads.changed();
      },
    }),
    requestSecret,
    ...tools,
  );
  return {
    /**
     * Adds W Code's own server to the servers of a run and what its subagents do to its events.
     * `end` closes the server with the run.
     */
    join(
      caller: Omit<Caller, "delegate">,
      origin: string,
      send: (event: AgentEvent) => void,
      others?: ServersForTurn,
    ) {
      const own = server.admit({ ...caller, delegate: threads.isTask(caller.turn) }, origin);
      const subagents = subagentTracker((value) => send({ type: "tool", value }));
      const servers: ServersForTurn = {
        report: () => {},
        ...others,
        servers: [own.server, ...(others?.servers ?? [])],
        watch: subagents.frame,
        secrets: deps.secrets,
      };
      const emit = (event: AgentEvent) =>
        send(event.type === "tool" ? { ...event, value: subagents.step(event.value) } : event);
      return { servers, emit, end: own.end };
    },
    fetch: server.fetch,
    ended(thread: string, outcome: Outcome) {
      if (outcome === "stopped") threads.stopDelegates(thread);
      threads.ended(thread, outcome);
    },
    async events(seen: number) {
      const { version, turns } = await threads.events(seen);
      return {
        version,
        turns,
        links,
        ...(projectsChanged > seen ? { projects: deps.projects() } : {}),
      };
    },
    unsaved: threads.unsaved,
    delivered(saved: Thread[]) {
      threads.delivered(saved);
      if (links.length) links = links.filter((link) => !holds(saved, link));
    },
    forget: threads.forget,
    close: threads.close,
  };
}
export type AgentApp = ReturnType<typeof agentApp>;

function holds(threads: Thread[], link: AgentLink) {
  const thread = threads.find((item) => item.id === link.thread);
  const { repository, number } = "pull" in link ? link.pull : link.issue;
  const linked = "pull" in link ? thread?.pullRequests : thread?.issues;
  return !!linked?.some((item) => item.repository === repository && item.number === number);
}
