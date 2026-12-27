import type { ServiceContext } from ".";
import { mergeChoice, newer, offered } from "./actions";
import { path, utc } from "./http";
import { splitPatch } from "./patch";
import type { PullService } from "./pulls";

type Person = { user: { name: string }; approved?: boolean };
type Ref = { displayId: string; latestCommit: string };
type Pull = {
  id: number;
  version: number;
  title: string;
  description?: string;
  draft?: boolean;
  state: string;
  author: Person;
  reviewers?: Person[];
  createdDate: number;
  updatedDate: number;
  fromRef: Ref;
  toRef: Ref;
};
type Page<T> = { values: T[]; nextPageStart?: number; isLastPage: boolean };
type Activity = {
  user: { name: string };
  createdDate: number;
  comment?: { text: string };
  commentAnchor?: { path: string; line?: number };
};
const strategy = { merge: "no-ff", squash: "squash", rebase: "rebase-ff-only" };
const normalize = (item: Pull): "open" | "merged" | "closed" =>
  item.state === "MERGED" ? "merged" : item.state === "OPEN" ? "open" : "closed";

export function dataCenterPulls({ api, host, site, repository, login }: ServiceContext): PullService {
  const [project, slug, ...extra] = repository.split("/");
  if (!project || !slug || extra.length) throw Error("Expected a Bitbucket project and repository.");
  const root = path`/projects/${project}/repos/${slug}`;
  const web = site + (project.startsWith("~") ? path`/users/${project.slice(1)}/repos/${slug}` : root);
  const pulls = root + "/pull-requests";
  const url = (number: number) => web + "/pull-requests/" + number;
  const detail = (number: number) => api.get<Pull>(pulls + "/" + number);
  const row = (item: Pull) => ({
    number: item.id,
    title: item.title,
    url: url(item.id),
    state: normalize(item),
    draft: !!item.draft,
    author: item.author.user.name,
    updatedAt: utc(item.updatedDate),
    createdAt: utc(item.createdDate),
    labels: [],
    review: item.reviewers?.some((r) => r.approved) ? "APPROVED" : null,
    checks: null,
    conflicts: false,
  });
  const files = async (number: number) =>
    splitPatch(await api.text(pulls + "/" + number + "/diff", { contextLines: 3 }));
  return {
    service: "Bitbucket Data Center",
    host,
    repository,
    viewer: login,
    url,
    async list({ state, involvement, text, labels, number, sort }, after) {
      if (labels.length) throw Error("Bitbucket Data Center does not support pull request labels.");
      const page = number
        ? { values: [await detail(number)], isLastPage: true, nextPageStart: undefined }
        : await api.get<Page<Pull>>(pulls, {
            start: Number(after ?? 0),
            limit: 50,
            state: state === "closed" ? "DECLINED" : state.toUpperCase(),
            order: sort === "oldest" ? "OLDEST" : "NEWEST",
            ...(involvement !== "all" && {
              "username.1": login,
              "role.1": involvement === "authored" ? "AUTHOR" : "REVIEWER",
            }),
          });
      const rows = page.values
        .filter(
          (item) =>
            (state === "all" || normalize(item) === state) &&
            item.title.toLowerCase().includes(text.toLowerCase()),
        )
        .map(row);
      if (sort === "updated") rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return {
        rows,
        total: null,
        next: !page.isLastPage && page.nextPageStart !== undefined ? String(page.nextPageStart) : null,
      };
    },
    async detail(number) {
      const at = pulls + "/" + number;
      const [item, changes, activity, settings] = await Promise.all([
        detail(number),
        files(number),
        api.get<Page<Activity>>(at + "/activities", { limit: 100 }),
        api
          .get<{ mergeConfig?: { strategies?: { id: string; enabled?: boolean }[] } }>(
            root + "/settings/pull-requests",
          )
          .catch(() => null),
      ]);
      const open = item.state === "OPEN";
      const enabled = settings?.mergeConfig?.strategies
        ?.filter((s) => s.enabled !== false)
        .map((s) => s.id);
      const merge = mergeChoice({
        merge: enabled?.includes(strategy.merge) ?? true,
        squash: enabled?.includes(strategy.squash),
        rebase: enabled?.includes(strategy.rebase),
      });
      return {
        ...row(item),
        body: item.description ?? "",
        base: item.toRef.displayId,
        head: item.fromRef.displayId,
        sha: item.fromRef.latestCommit,
        changedFiles: changes.length,
        requested: (item.reviewers ?? []).filter((r) => !r.approved).map((r) => r.user.name),
        assignees: [],
        events: activity.values.flatMap(({ comment, user, createdDate, commentAnchor }) =>
          comment
            ? [
                {
                  author: user.name,
                  date: utc(createdDate),
                  body: comment.text,
                  location:
                    commentAnchor &&
                    commentAnchor.path + (commentAnchor.line ? ":" + commentAnchor.line : ""),
                },
              ]
            : [],
        ),
        partial: !activity.isLastPage,
        partialChecks: true,
        runs: [],
        merge,
        can: offered({
          comment: true,
          close: open,
          reopen: item.state === "DECLINED",
          merge: open && !item.draft && merge.methods.length,
        }),
      };
    },
    async files(number, page) {
      return (await files(number)).slice((page - 1) * 30, page * 30);
    },
    async defaultBranch() {
      return (await api.get<Ref>(root + "/branches/default")).displayId;
    },
    async openFor(branch) {
      const page = await api.get<Page<Pull>>(pulls, {
        state: "OPEN",
        direction: "OUTGOING",
        at: "refs/heads/" + branch,
      });
      const item = page.values.find((p) => p.fromRef.displayId === branch);
      return item && row(item);
    },
    async create({ head, base, title, body, draft }) {
      const ref = (branch: string) => ({
        id: "refs/heads/" + branch,
        repository: { slug, project: { key: project } },
      });
      return (
        await api.post<Pull>(pulls, {
          title,
          description: body,
          fromRef: ref(head),
          toRef: ref(base),
          draft,
          reviewers: [],
        })
      ).id;
    },
    async act(number, action) {
      const at = pulls + "/" + number;
      if (action.kind === "comment") return api.post(at + "/comments", { text: action.body });
      const item = await detail(number);
      if (action.kind === "merge") {
        if (item.fromRef.latestCommit !== action.sha) throw newer();
        return api.post(at + "/merge", { version: item.version, strategyId: strategy[action.method] });
      }
      if (action.kind === "close" || action.kind === "reopen")
        return api.post(at + (action.kind === "close" ? "/decline" : "/reopen"), {
          version: item.version,
        });
      throw Error("Open this pull request in Bitbucket to make that change.");
    },
  };
}
