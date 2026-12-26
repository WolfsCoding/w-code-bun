import type { Branch, PullProvider } from "@w-code/pulls/provider";
import type {
  PullDetail,
  PullFile,
  PullFilters,
  PullLink,
  PullOptions,
  PullRef,
  PullRow,
  PullThread,
} from "@w-code/pulls/model";
import { linkOf } from "@w-code/pulls/model";
import { checkFilters } from "@w-code/pulls/filters";
import { readAction, type ServiceAction } from "./actions";
import { count } from "./patch";

/** A filter as the services take it: the words, and the labels or number typed among them. */
export type PullSearch = Pick<PullFilters, "state" | "involvement" | "sort"> & {
  text: string;
  labels: string[];
  number?: number;
};
type Known = "host" | "repository";
/** A comment or review. `location` is the file, or file and line, that a comment is on. */
export type PullEvent = {
  author: string;
  date: string;
  body: string;
  state?: string;
  location?: string;
  resolved?: boolean;
  /** The conversation it is part of, where the service tells several on one line apart. */
  thread?: { id: string } & Partial<Pick<PullThread, "side" | "canReply" | "canResolve">>;
};
type Offers = Pick<PullDetail, "can" | "merge" | "verdicts">;
export type ServiceDetail = Omit<
  PullDetail,
  Known | "service" | "viewer" | keyof Offers | "events" | "threads"
> &
  Partial<Offers> & { events: PullEvent[] };
export type NewRequest = {
  title: string;
  body: string;
  head: string;
  base: string;
  draft: boolean;
};
/**
 * What a service has to answer for its pull requests, each for the one repository it is bound to.
 * `pullsOf` turns it into the `PullProvider` the pages use, with the checks they all share.
 */
export type PullService = {
  service: string;
  host: string;
  repository: string;
  viewer: string;
  /** `after` is a cursor this service gave out before. */
  list(
    search: PullSearch,
    after: string | null,
  ): Promise<{ rows: Omit<PullRow, Known>[]; total: number | null; next: string | null }>;
  detail(number: number): Promise<ServiceDetail>;
  /** At most 30 per page. Lines are counted from the patch where the service leaves them out. */
  files(
    number: number,
    page: number,
  ): Promise<(Omit<PullFile, "additions" | "deletions"> & Partial<PullFile>)[]>;
  defaultBranch(): Promise<string>;
  /** The open pull request of a branch of this repository. */
  openFor(branch: string): Promise<Pick<PullLink, "number" | "title" | "draft"> | undefined>;
  create(request: NewRequest): Promise<number>;
  /** Runs one of the writes that `can` listed. Left out where nothing can be changed from here. */
  act?(number: number, action: ServiceAction): Promise<unknown>;
  options?(search: string): Promise<PullOptions>;
  url(number: number): string;
};

function read(filters: PullFilters): PullSearch {
  checkFilters(filters);
  const { search, state, involvement, sort, label } = filters;
  const labels: string[] = label ? [label] : [];
  const text = search
    .replace(/(^|\s)label:(?:"([^"]+)"|(\S+))/gi, (_, space, quoted, word) => {
      labels.push(quoted ?? word);
      return space;
    })
    .replace(/\s+/g, " ")
    .trim();
  const number = /^#?([1-9]\d{0,9})$/.exec(text)?.[1];
  return { state, involvement, sort, labels, text, ...(number && { number: Number(number) }) };
}

/** The conversations on lines, one per place unless the service has its own, apart from the other comments and reviews. */
function conversations(found: PullEvent[]) {
  const events: PullDetail["events"] = [];
  const threads = new Map<string, PullThread>();
  for (const { location, resolved = false, thread: own, ...event } of found.toSorted((a, b) =>
    a.date.localeCompare(b.date),
  )) {
    const comment = { id: [event.date, event.author, location].join(" "), ...event };
    if (!location) {
      events.unshift(comment);
      continue;
    }
    const [, path, line] = /^(.+?)(?::(\d+))?$/.exec(location)!;
    const id = own?.id ?? location;
    const thread = threads.get(id) ?? {
      path,
      side: "right",
      ...(line && { line: Number(line) }),
      resolved: true,
      outdated: false,
      canReply: false,
      canResolve: false,
      comments: [],
      partial: false,
      ...own,
      id,
    };
    thread.resolved &&= resolved;
    thread.comments.push(comment);
    // The one with the latest comment goes first.
    threads.delete(id);
    threads.set(id, thread);
  }
  return { events, threads: [...threads.values()].reverse() };
}

export function pullsOf(service: PullService): PullProvider {
  const { host, repository, viewer } = service;
  const known = { host, repository };
  function numberOf(ref: PullRef) {
    if (
      typeof ref?.repository !== "string" ||
      ref.host !== host ||
      ref.repository.toLowerCase() !== repository.toLowerCase()
    )
      throw Error("This pull request belongs to a different repository.");
    if (!Number.isSafeInteger(ref.number) || ref.number < 1) throw Error("Invalid pull request number.");
    return ref.number;
  }
  const link = (
    { number, title, draft }: Pick<PullLink, "number" | "title" | "draft">,
    head: string,
  ): PullLink => ({ ...known, number, title, draft, head, state: "open", url: service.url(number) });

  return {
    scope: known,
    async list(filters, after) {
      if (after !== null && (typeof after !== "string" || after.length > 4096))
        throw Error("Invalid pull request filters.");
      const search = read(filters);
      const { author, drafts, review, checks } = filters;
      if (review || checks)
        throw Error(`${service.service} does not filter its list by reviews or checks.`);
      const { rows, total, next } = await service.list(search, after);
      const wanted = rows.filter(
        (row) =>
          (!author || row.author.toLowerCase() === author.toLowerCase()) &&
          (!drafts || row.draft === (drafts === "only")),
      );
      return {
        next,
        ...known,
        service: service.service,
        // The service counted those that were left out here too.
        total: author || drafts ? null : total,
        rows: wanted.map((row) => ({ ...row, ...known })),
      };
    },
    async detail(ref) {
      const detail = await service.detail(numberOf(ref));
      return {
        can: [],
        merge: { methods: [], queue: false },
        verdicts: [],
        ...detail,
        ...known,
        service: service.service,
        viewer,
        ...conversations(detail.events),
      };
    },
    async links(refs) {
      const found: PullLink[] = [];
      for (const { number, ...at } of refs) {
        if (at.host !== host || at.repository.toLowerCase() !== repository.toLowerCase()) continue;
        const detail = await service.detail(number).catch(() => undefined);
        if (detail) found.push(linkOf({ ...detail, ...known }));
      }
      return found;
    },
    async viewed(ref) {
      numberOf(ref);
      return {};
    },
    async reactions(ref) {
      numberOf(ref);
      return {};
    },
    async options(search) {
      if (typeof search !== "string" || search.length > 256) throw Error("Invalid search.");
      return (
        (await service.options?.(search)) ?? {
          labels: [],
          people: [],
          more: { labels: false, people: false },
        }
      );
    },
    async files(ref, page) {
      const number = numberOf(ref);
      if (!Number.isInteger(page) || page < 1 || page > 100) throw Error("Invalid file page.");
      return (await service.files(number, page)).map((file) => ({ ...count(file.patch), ...file }));
    },
    async act(ref, action) {
      const number = numberOf(ref);
      if (!service.act) throw Error(`Open the pull request on ${service.service} to change it.`);
      await service.act(number, readAction(action));
    },
    // The text comes from the commits alone, so nothing from the chat reaches the service.
    async draft(work: Branch, base) {
      const [bases, main] = await Promise.all([work.remoteBranches(), service.defaultBranch()]);
      const target = base ?? (bases.includes(main) ? main : bases[0]);
      if (!target)
        throw Error("Fetch origin first. It has no branches here to open a pull request against.");
      const { commits, ...compared } = await work.comparison(target);
      const { branch } = compared;
      const open = branch ? await service.openFor(branch) : undefined;
      return {
        ...compared,
        repository,
        base: target,
        bases,
        commits: commits.length,
        title: commits[0]?.subject ?? "",
        body:
          commits.length > 1
            ? commits.map(({ subject }) => "- " + subject).join("\n")
            : (commits[0]?.body ?? ""),
        existing: open && link(open, branch),
      };
    },
    async create(work, pull) {
      const { head, branch, base, title, body, draft } = pull;
      if (
        [head, branch, base, title, body].some((value) => typeof value !== "string") ||
        typeof draft !== "boolean" ||
        title.length > 256 ||
        body.length > 65536
      )
        throw Error("Invalid pull request.");
      if (!title.trim()) throw Error("Enter a title.");
      if (branch === base) throw Error("Choose a branch other than " + base + ".");
      if (!(await work.comparison(base)).commits.length)
        throw Error("There are no commits to propose. Commit your changes first.");
      await work.push(head, branch);
      const request = { title: title.trim(), body: body.trim(), head: branch, base, draft };
      const number = await service.create(request);
      if (!Number.isSafeInteger(number) || number < 1)
        throw Error(
          `${service.service} gave no pull request number. Check ${service.service} before you retry.`,
        );
      return link({ number, title: request.title, draft }, branch);
    },
  };
}
