import { useEffect, useMemo, useState } from "react";
import { defaultFilters, issueName, type IssueLink } from "@w-code/issues/types";
import { defaults as pullFilters, type PullLink } from "@w-code/pulls/model";
import { mentionLink, referenceLink } from "@w-code/contracts/mentions";
import type { Info, Project, Thread } from "@w-code/contracts";
import { useWorkspace, type Workspace } from "../app/workspace";
import { cliProviders } from "@w-code/agents/providers";
import { lower } from "../palette/match";
import type { Suggestion } from "./commands";
import { modelsOf, names, searchModels } from "./models";
import { loadModels, useLiveModels } from "./useModels";

type Reference = Suggestion & { number: number; updated: number; linked?: boolean };
type Found = { rows: Reference[]; problem?: string };

const words = (text: string) => lower(text.normalize("NFC")).split(/\s+/).filter(Boolean);
const matches = (text: string, query: string) => {
  const folded = lower(text);
  return words(query).every((word) => folded.includes(word));
};

// The menu asks again after a minute, so a list opened twice in a row costs one request.
const lists = new Map<string, { at: number; result: Promise<Found> }>();
function listReferences(ws: Workspace, query: string) {
  const key = ws.root + "\n" + query;
  const known = lists.get(key);
  if (known && Date.now() - known.at < 60000) return known.result;
  const result = Promise.allSettled([
    ws.call("pulls", { ...pullFilters, state: "all", search: query }, null),
    ws.call("issueList", { ...defaultFilters, status: "all", q: query }),
  ]).then(([pulls, issues]): Found => {
    const rows: Reference[] = [];
    if (pulls.status === "fulfilled")
      for (const pull of pulls.value.rows)
        rows.push({
          group: "Pull requests",
          name: `#${pull.number} ${pull.title}`,
          hint: `${pull.draft ? "draft" : pull.state} · ${pull.author}`,
          mention: referenceLink("pull", pull),
          pull,
          number: pull.number,
          updated: Date.parse(pull.updatedAt) || 0,
        });
    if (issues.status === "fulfilled")
      for (const issue of issues.value.rows)
        rows.push({
          group: "Issues",
          name: `#${issue.number} ${issue.title}`,
          hint: `${issue.state.toLowerCase()} · ${issue.author}`,
          mention: referenceLink("issue", issue),
          number: issue.number,
          updated: Date.parse(issue.updatedAt) || 0,
        });
    if (pulls.status === "fulfilled") return { rows };
    lists.delete(key);
    const { reason } = pulls;
    return {
      rows,
      problem: rows.length ? undefined : reason instanceof Error ? reason.message : String(reason),
    };
  });
  lists.set(key, { at: Date.now(), result });
  return result;
}

/** The ones linked to the thread first, and an exact number before everything. */
function rankReferences(rows: Reference[], query: string) {
  const known = new Map<string, Reference>();
  for (const row of rows) {
    const old = known.get(row.mention!);
    known.set(row.mention!, old?.linked ? { ...row, linked: true } : (old ?? row));
  }
  const number = /^\d+$/.test(query) ? Number(query) : undefined;
  return [...known.values()]
    .filter((row) =>
      number === undefined ? true : row.number === number || String(row.number).startsWith(query),
    )
    .sort(
      (a, b) =>
        Number(b.number === number) - Number(a.number === number) ||
        Number(!!b.linked) - Number(!!a.linked) ||
        b.updated - a.updated,
    );
}

function linkedReferences(thread: Thread): Reference[] {
  const row = (kind: "pull" | "issue", link: PullLink | IssueLink) => ({
    group: kind === "pull" ? "Pull requests" : "Issues",
    name: `${issueName(link)} ${link.title}`,
    hint: "Linked to this thread",
    mention: referenceLink(kind, link),
    number: link.number,
    updated: 0,
    linked: true,
  });
  return [
    ...(thread.pullRequests ?? []).map((link) => ({ ...row("pull", link), pull: link })),
    ...(thread.issues ?? []).map((link) => row("issue", link)),
  ];
}

const none: Suggestion[] = [];
/**
 * What `#` and `@` offer besides files: pull requests and issues, or threads, projects and
 * models. `note` says why the list is short.
 */
export function useMentions(
  token: string,
  thread: Thread,
  threads: Thread[],
  projects: Project[],
  info: Pick<Info, "providers" | "scratch">,
): { items: Suggestion[]; note?: string } {
  const ws = useWorkspace();
  const live = useLiveModels();
  const [found, set] = useState<Found & { query: string }>();
  const query = token[0] === "#" ? token.slice(1) : undefined;
  useEffect(() => {
    if (query === undefined) return;
    let active = true;
    const timer = setTimeout(
      () => void listReferences(ws, query).then((next) => active && set({ ...next, query })),
      query ? 250 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [ws, query]);
  const naming = token[0] === "@" && !token.includes("/");
  useEffect(() => {
    if (naming)
      for (const provider of cliProviders) if (info.providers[provider]) loadModels({ provider });
  }, [naming, info.providers]);

  return useMemo(() => {
    if (query !== undefined) {
      const rows = [...linkedReferences(thread), ...(found?.rows ?? [])].filter(
        (row) => found?.query === query || matches(row.name, query),
      );
      const ranked = rankReferences(rows, query);
      const items = ["Pull requests", "Issues"].flatMap((group) =>
        ranked.filter((row) => row.group === group).slice(0, 12),
      );
      // An exact number is what Enter should take, whichever group it is in.
      if (ranked[0]?.group === "Issues" && String(ranked[0].number) === query)
        items.sort((a, b) => Number(b.group === "Issues") - Number(a.group === "Issues"));
      return {
        items,
        note: found?.query !== query ? "Searching GitHub…" : found.problem,
      };
    }
    if (!naming) return { items: none };
    const typed = token.slice(1).replaceAll(":", " ");
    const limit = typed ? 8 : 4;
    const nameOf = (id: string) => projects.find((project) => project.id === id)?.name;
    const items: Suggestion[] = [
      ...threads
        .filter(
          (item) =>
            item.id !== thread.id &&
            !item.archivedAt &&
            item.messages.length > 0 &&
            matches(item.title, typed),
        )
        .sort((a, b) => b.updated - a.updated)
        .slice(0, limit)
        .map((item) => ({
          group: "Threads",
          name: item.title,
          hint: nameOf(item.project),
          mention: mentionLink(item.title, { kind: "thread", id: item.id }),
        })),
      ...projects
        .filter((project) => project.id !== info.scratch && matches(project.name, typed))
        .slice(0, limit)
        .map((project) => ({
          group: "Projects",
          name: project.name,
          hint: project.root,
          mention: mentionLink(project.name, { kind: "project", id: project.root }),
        })),
      ...searchModels(
        cliProviders
          .filter((provider) => info.providers[provider])
          .flatMap((provider) =>
            modelsOf(live, { provider })
              .filter((model) => !model.legacy && !model.hidden)
              .map((model) => ({ ...model, provider })),
          ),
        typed,
        new Set(),
      )
        .slice(0, limit)
        .map((model) => ({
          group: "Models",
          name: model.name,
          hint: names[model.provider],
          provider: model.provider,
          mention: mentionLink(model.name, { kind: "model", provider: model.provider, id: model.id }),
        })),
    ];
    return { items };
  }, [token, query, naming, found, thread, threads, projects, info, live]);
}
