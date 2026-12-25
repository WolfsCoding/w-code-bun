import type { PullFilters } from "./model";

const choices = {
  state: ["open", "closed", "merged", "all"],
  involvement: ["all", "authored", "reviewing"],
  sort: ["updated", "newest", "oldest", "comments"],
  drafts: [undefined, "only", "hide"],
  review: [undefined, "approved", "changes_requested", "required", "none"],
  checks: [undefined, "success", "failure"],
} as const;

/** Throws unless a page sent filters as the services take them. */
export function checkFilters(filters: PullFilters) {
  const listed = (key: keyof typeof choices) =>
    (choices[key] as readonly unknown[]).includes(filters[key]);
  const { search, author, label } = filters ?? {};
  if (
    typeof search !== "string" ||
    search.length > 256 ||
    !(Object.keys(choices) as (keyof typeof choices)[]).every(listed) ||
    (author !== undefined && !/^[\w.@-]{1,100}(?:\[bot\])?$/.test(author)) ||
    (label !== undefined && (typeof label !== "string" || !/^[^"\r\n]{1,100}$/.test(label)))
  )
    throw Error("Invalid pull request filters.");
}

/** GitHub's words for the filters it has in its search. */
export const qualifiers = ({ author, label, drafts, review, checks }: PullFilters) => [
  // A bot is an app to the search, and its login ends in "[bot]" everywhere else.
  author && "author:" + author.replace(/^(.+)\[bot\]$/, "app/$1"),
  label && `label:"${label}"`,
  drafts && "draft:" + (drafts === "only"),
  review && "review:" + review,
  checks && "status:" + checks,
];
