import type { Database } from "bun:sqlite";
import type { AgentEvent } from "@w-code/agents";
import type { ServersForTurn } from "@w-code/agents/mcp";
import { subagentTracker } from "@w-code/agents/subagents";
import { sameIssue } from "@w-code/issues/types";
import { samePull } from "@w-code/pulls/model";
import type { AgentLink, Thread } from "@w-code/contracts";
import { agentServer, type AgentTool, type Caller } from "./agentServer";
import { agentThreads } from "./agentThreads";
import { agentTools } from "./agentTools";
import type { Settings } from "./background";
import type { Outcome } from "./delegatedTasks";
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
     * `end` closes the server with the run. A process that goes on after it calls `rest` instead,
     * and `renew` for its next turn.
     */
    join(
      caller: Omit<Caller, "delegate">,
      origin: string,
      send: (event: AgentEvent) => void,
      others?: ServersForTurn,
    ) {
      const whole = (caller: Omit<Caller, "delegate">) => ({
        ...caller,
        delegate: threads.isTask(caller.turn),
      });
      threads.began(caller.thread, caller.turn);
      const own = server.admit(whole(caller), origin);
      const servers: ServersForTurn = {
        report: () => {},
        ...others,
        servers: [own.server, ...(others?.servers ?? [])],
        secrets: () => [...deps.secrets(), ...(others?.secrets?.() ?? [])],
      };
      return {
        servers,
        emit: subagentTracker(send),
        rest: own.rest,
        /** Returns the `emit` of that turn. */
        renew(caller: Omit<Caller, "delegate">, send: (event: AgentEvent) => void) {
          own.enter(whole(caller));
          return subagentTracker(send);
        },
        end: own.end,
      };
    },
    /** Starts a turn an agent wants by itself, on the `settings` its process has. */
    async wake(settings: Settings, prompt: string) {
      const thread = (await deps.read()).find((item) => item.id === settings.id);
      if (!thread || thread.archivedAt) throw Error("The thread is gone.");
      const same = { ...thread, ...settings, fresh: undefined, resumeSessionAt: undefined } as Thread;
      await threads.start(same, prompt, "a background command", { wake: true });
    },
    changed: threads.changed,
    isTask: threads.isTask,
    fetch: server.fetch,
    ended(thread: string, outcome: Outcome) {
      if (outcome === "stopped") threads.stopDelegates(thread);
      void threads.ended(thread);
    },
    recover: threads.recover,
    start: threads.start,
    steer: threads.steer,
    senderOf: threads.senderOf,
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
  return "pull" in link
    ? !!thread?.pullRequests?.some((item) => samePull(item, link.pull))
    : !!thread?.issues?.some((item) => sameIssue(item, link.issue));
}
