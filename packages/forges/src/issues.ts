import type { IssueProvider } from "@w-code/issues/provider";
import type {
  CommentPage,
  IssueAction,
  IssueDetail,
  IssueFilters,
  IssueOptions,
  IssueRow,
  NewIssue,
} from "@w-code/issues/types";

type Known = "host" | "repository" | "key" | "url";
export type ServiceIssue = Omit<IssueRow, Known>;
/** Nothing in `can` makes an issue read-only. */
export type ServiceIssueDetail = Omit<IssueDetail, Known | "service">;

/** For services that only know open and closed. */
export const openOrClosed = (state: IssueRow["state"]) => ({
  status: state === "OPEN" ? "Open" : "Closed",
  statuses: [
    state === "OPEN"
      ? { id: "closed", name: "Close issue", state: "CLOSED" as const, stateReason: null }
      : { id: "open", name: "Reopen issue", state: "OPEN" as const, stateReason: null },
  ],
});
/** For services that do not say what an account may do. They give their reason for a refusal. */
export const everything: IssueAction["kind"][] = ["status", "edit", "comment", "labels", "assignees"];
export const allowed = (rights: Record<IssueAction["kind"], boolean | undefined>) =>
  everything.filter((kind) => rights[kind]);

/** The one item with this name. A name that two people share picks neither. */
export function named<T>(items: T[], name: string, nameOf: (item: T) => string, none: string): T {
  const found = items.filter((item) => nameOf(item) === name);
  if (found.length > 1) throw Error(`More than one is called "${name}". Choose on the service itself.`);
  if (!found.length) throw Error(none);
  return found[0];
}
/** The ids of a complete list of names. What the issue already has keeps its id, offered or not. */
export const idsOf = <T extends { id: string | number }>(
  names: string[],
  has: T[],
  offered: T[],
  nameOf: (item: T) => string,
  none: (name: string) => string,
): T["id"][] =>
  names.map(
    (name) => (has.find((item) => nameOf(item) === name) ?? named(offered, name, nameOf, none(name))).id,
  );

/**
 * What a service has to answer for its issues, each for the one repository, team or project it is
 * bound to. `issuesOf` turns it into the `IssueProvider` the page uses.
 */
export type IssueService = {
  service: string;
  host: string;
  repository: string;
  list(
    filters: IssueFilters,
    after: string | null,
  ): Promise<{ rows: ServiceIssue[]; next: string | null }>;
  detail(number: number): Promise<ServiceIssueDetail>;
  comments(number: number, before: string): Promise<CommentPage>;
  options(): Promise<IssueOptions>;
  /** Left out where the service only lets others read. */
  create?(issue: NewIssue): Promise<number>;
  /** Left out where nothing about an issue can be changed. */
  change?: IssueProvider["change"];
  url(number: number): string;
  /** The name of an issue, where that is not `#12`. */
  key?(number: number): string;
};

export function issuesOf(service: IssueService, account?: string): IssueProvider {
  const scope = { ...(account && { account }), host: service.host, repository: service.repository };
  const place = (number: number) => ({
    ...scope,
    number,
    url: service.url(number),
    ...(service.key && { key: service.key(number) }),
  });
  return {
    scope,
    async list(filters, after) {
      const { rows, next } = await service.list(filters, after);
      return {
        ...scope,
        service: service.service,
        creates: !!service.create,
        rows: rows.map((row) => ({ ...row, ...place(row.number) })),
        next,
      };
    },
    async detail(number) {
      const detail = await service.detail(number);
      return { ...detail, ...place(number), service: service.service };
    },
    comments: (number, before) => service.comments(number, before),
    options: () => service.options(),
    async create(issue) {
      if (!service.create) throw Error(`Open a new issue on ${service.service}.`);
      const number = await service.create(issue);
      if (!Number.isSafeInteger(number) || number < 1)
        throw Error(
          `${service.service} gave no issue number. Check ${service.service} before you retry.`,
        );
      return { ...place(number), title: issue.title };
    },
    async change(number, change) {
      if (!service.change) throw Error(`Open the issue on ${service.service} to change it.`);
      await service.change(number, change);
    },
  };
}

/** A page number as a cursor, for services that count pages. */
export function pageOf(cursor: string | null) {
  const page = cursor === null ? 1 : Number(cursor);
  if (!Number.isSafeInteger(page) || page < 1) throw Error("Invalid page.");
  return page;
}

/** The key of a Linear team or Jira project, as it goes into searches and issue names. */
export function keyOf(repository: string) {
  const key = repository.toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,60}$/.test(key)) throw Error("Invalid team or project key.");
  return key;
}
