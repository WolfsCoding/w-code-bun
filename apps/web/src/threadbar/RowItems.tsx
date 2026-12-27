// What a row shows and its hover card follow T3 Code's SidebarThreadRow. See licenses/t3code.txt.
import type { ComponentType, MouseEvent, ReactNode } from "react";
import {
  Bot,
  Bug,
  CalendarClock,
  CircleAlert,
  FolderGit2,
  GitBranch,
  GitFork,
  Server,
  SquareTerminal,
} from "@w-code/icons";
import type { RowItem } from "@w-code/preferences/rowLayout";
import { issueName, type IssueLink } from "@w-code/issues/types";
import type { Project, Thread } from "@w-code/contracts";
import type { PullLink } from "@w-code/pulls/model";
import { ProjectIcon } from "../projects/ProjectIcon";
import { signals } from "../pulls/Controls";

/** What the sidebar knows about a thread that the thread does not hold itself. */
export type RowFacts = {
  branch?: string;
  terminals: number;
  subagents: number;
};
export type RowLinks = {
  openPull: (link: PullLink) => void;
  openIssue: (link: IssueLink) => void;
};
type Item = {
  thread: Thread;
  project: Pick<Project, "id" | "name" | "icon">;
  provider: string;
  facts: RowFacts;
};

const count = (amount: number, one: string) => `${amount} ${one}${amount === 1 ? "" : "s"}`;
const terminals = (amount: number) => count(amount, "open terminal");
const subagents = (amount: number) => count(amount, "subagent") + " running";
const pullSignal = (link: PullLink) => signals[link.draft ? "DRAFT" : link.state];

/** Opens a link in the row's button. The thread's menu has it too, for the keyboard. */
function Badge<Link extends { title: string }>({
  links: [link, ...more],
  name,
  state,
  tone = "",
  icon: Icon,
  open,
}: {
  links: Link[];
  name: (link: Link) => string;
  state?: string;
  tone?: string;
  icon: ComponentType;
  open: (link: Link) => void;
}) {
  return (
    <span
      className={"row tb-badge " + tone}
      data-tip={name(link) + " " + link.title + (state ? " · " + state : "")}
      onClick={(e: MouseEvent) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.stopPropagation();
        open(link);
      }}
    >
      <Icon />
      {name(link)}
      {more.length > 0 && <small>+{more.length}</small>}
    </span>
  );
}

/** The items that show something for this thread. The title and the time are the row's own. */
export function rowItems(
  { thread, project, provider, facts }: Item,
  { openPull, openIssue }: RowLinks,
  layout: import("@w-code/preferences/rowLayout").RowLayout,
): Partial<Record<RowItem, ReactNode>> {
  const { pullRequests = [], issues = [] } = thread;
  const [state, Icon, tone] = pullRequests.length ? pullSignal(pullRequests[0]) : [];
  return {
    projectIcon: <ProjectIcon project={project} />,
    projectName: <span className="clip">{project.name}</span>,
    environment: (
      <>
        <Server aria-label="Local environment" />
        {!layout.compactEnvironment && <span className="clip">Local</span>}
      </>
    ),
    branch: facts.branch && (
      <span className="row tb-branch" data-tip={layout.compactBranch ? facts.branch : undefined}>
        <GitBranch aria-label="Branch" />
        {!layout.compactBranch && <span className="clip">{facts.branch}</span>}
      </span>
    ),
    terminals: facts.terminals > 0 && (
      <span className="row tb-count" data-tip={terminals(facts.terminals)}>
        <SquareTerminal aria-label="Open terminals" />
        {facts.terminals}
      </span>
    ),
    subagents: facts.subagents > 0 && (
      <span className="row tb-count" data-tip={subagents(facts.subagents)}>
        <Bot aria-label="Running subagents" />
        {facts.subagents}
      </span>
    ),
    pullRequest: Icon && (
      <Badge
        links={pullRequests}
        name={(link) => "#" + link.number}
        state={state}
        tone={"tb-pr pr-" + (tone || "neutral")}
        icon={Icon}
        open={openPull}
      />
    ),
    issues: issues.length > 0 && <Badge links={issues} name={issueName} icon={Bug} open={openIssue} />,
    agent: <img alt={provider} draggable={false} src={"/" + thread.provider + ".svg"} />,
  };
}

export function ThreadCard({
  thread,
  project,
  provider,
  facts,
  origin,
  failed,
}: Item & { origin?: string; failed?: "Failed" | "Limited" }) {
  const { pullRequests = [], issues = [], worktree, scheduled } = thread;
  const line = (Icon: ComponentType, text: ReactNode, key?: string) => (
    <span className="tb-card-line" key={key}>
      <Icon />
      <span>{text}</span>
    </span>
  );
  return (
    <span className="tb-card">
      <strong className="clip">{thread.title}</strong>
      <span className="tb-card-line">
        <ProjectIcon project={project} />
        <span>{project.name}</span>
      </span>
      {line(Server, "Local")}
      {facts.branch && line(GitBranch, facts.branch)}
      {worktree && line(FolderGit2, worktree)}
      <span className="tb-card-line">
        <img alt="" src={"/" + thread.provider + ".svg"} data-provider={thread.provider} />
        <span>{provider + (thread.model ? " · " + thread.model : "")}</span>
      </span>
      {origin && line(thread.agent ? Bot : GitFork, origin)}
      {scheduled !== undefined &&
        line(CalendarClock, "Started by the scheduled task “" + scheduled + "”")}
      {facts.terminals > 0 && line(SquareTerminal, terminals(facts.terminals))}
      {facts.subagents > 0 && line(Bot, subagents(facts.subagents))}
      {pullRequests.map((link) => {
        const [state, Icon, tone] = pullSignal(link);
        return (
          <span className="tb-card-line" key={link.url}>
            <Icon className={"pr-" + (tone || "neutral")} />
            <span>{`#${link.number} ${link.title} · ${state}`}</span>
          </span>
        );
      })}
      {issues.map((link) => line(Bug, issueName(link) + " " + link.title, link.url))}
      {failed && (
        <span className="tb-card-line" data-status={failed}>
          <CircleAlert />
          <span>{failed === "Limited" ? "Usage limit reached" : thread.messages.at(-1)?.text}</span>
        </span>
      )}
    </span>
  );
}
