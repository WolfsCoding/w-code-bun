import type { IssueProvider } from "../issues/provider";
import type {
  CommentPage,
  IssueDetail,
  IssueFilters,
  IssueOptions,
  IssueRow,
  NewIssue,
} from "../issues/types";

type Known = "host" | "repository" | "key" | "url";
export type ServiceIssue = Omit<IssueRow, Known>;
export type ServiceIssueDetail = Omit<IssueDetail, Known | "service" | "writable">;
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
  url(number: number): string;
  /** The name of an issue, where that is not `#12`. */
  key?(number: number): string;
};

export function issuesOf(service: IssueService): IssueProvider {
  const scope = { host: service.host, repository: service.repository };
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
      return { ...detail, ...place(number), service: service.service, writable: false };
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
