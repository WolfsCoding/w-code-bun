import type { Branch, PullProvider } from "../pulls/provider";
import type { PullDetail, PullFile, PullFilters, PullLink, PullRef, PullRow } from "../pulls/model";
import { count } from "./patch";

/** A filter as the services take it: the words, and the labels or number typed among them. */
export type PullSearch = Omit<PullFilters, "search"> & {
  text: string;
  labels: string[];
  number?: number;
};
type Known = "host" | "repository";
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
  detail(number: number): Promise<Omit<PullDetail, Known | "service" | "viewer" | "can" | "merge">>;
  /** At most 30 per page. Lines are counted from the patch where the service leaves them out. */
  files(
    number: number,
    page: number,
  ): Promise<(Omit<PullFile, "additions" | "deletions"> & Partial<PullFile>)[]>;
  defaultBranch(): Promise<string>;
  /** The open pull request of a branch of this repository. */
  openFor(branch: string): Promise<Pick<PullLink, "number" | "title" | "draft"> | undefined>;
  create(request: NewRequest): Promise<number>;
  url(number: number): string;
};

const choices = {
  state: ["open", "closed", "merged", "all"],
  involvement: ["all", "authored", "reviewing"],
  sort: ["updated", "newest", "oldest", "comments"],
} as const;

function read(filters: PullFilters): PullSearch {
  if (
    !filters ||
    typeof filters.search !== "string" ||
    filters.search.length > 256 ||
    Object.entries(choices).some(
      ([key, values]) => !(values as readonly string[]).includes(filters[key as keyof typeof choices]),
    )
  )
    throw Error("Invalid pull request filters.");
  const { search, state, involvement, sort } = filters;
  const labels: string[] = [];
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
    async list(filters, after) {
      if (after !== null && (typeof after !== "string" || after.length > 4096))
        throw Error("Invalid pull request filters.");
      const { rows, ...page } = await service.list(read(filters), after);
      return {
        ...page,
        ...known,
        service: service.service,
        rows: rows.map((row) => ({ ...row, ...known })),
      };
    },
    async detail(ref) {
      const detail = await service.detail(numberOf(ref));
      return {
        ...detail,
        ...known,
        service: service.service,
        viewer,
        can: [],
        merge: { methods: [], queue: false },
        events: detail.events.toSorted((a, b) => b.date.localeCompare(a.date)),
      };
    },
    async files(ref, page) {
      const number = numberOf(ref);
      if (!Number.isInteger(page) || page < 1 || page > 100) throw Error("Invalid file page.");
      return (await service.files(number, page)).map((file) => ({ ...count(file.patch), ...file }));
    },
    async act(ref) {
      numberOf(ref);
      throw Error(`Open the pull request on ${service.service} to change it.`);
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
