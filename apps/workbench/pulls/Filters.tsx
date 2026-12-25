import { useEffect, useState, type ReactNode } from "react";
import { ListFilter } from "lucide-react";
import type { PullFilters, PullOptions, PullRow } from "../../../packages/pulls/model";
import { useWorkspace } from "../app/workspace";
import { Select } from "../ui/Select";
import { Menu } from "./Controls";

type Props = {
  filters: PullFilters;
  update: (patch: Partial<PullFilters>) => void;
  reset: () => void;
  /** The authors and labels in them can be picked without asking the service. */
  rows: PullRow[];
  /** Undefined where there is only one project. */
  everywhere?: boolean;
  setEverywhere: (everywhere: boolean) => void;
};

/** How many filters narrow the list. */
export const countFilters = ({
  state,
  involvement,
  author,
  label,
  drafts,
  review,
  checks,
}: PullFilters) =>
  [state !== "open", involvement !== "all", author, label, drafts, review, checks].filter(Boolean)
    .length;

export function PullFilterMenu(props: Props) {
  const count = countFilters(props.filters);
  return (
    <Menu
      title="Filter pull requests"

      button={
        <>
          <ListFilter />
          Filters{count > 0 && " " + count}
        </>
      }
    >
      {(open) => open && <Fields {...props} />}
    </Menu>
  );
}

function Fields({ filters, update, reset, rows, everywhere, setEverywhere }: Props) {
  const ws = useWorkspace();
  const [options, show] = useState<PullOptions>();
  useEffect(() => {
    if (everywhere) return;
    let current = true;
    ws.call("pullOptions", "").then(
      (found) => current && show(found),
      // What the list has can still be picked.
      () => {},
    );
    return () => {
      current = false;
    };
  }, [ws, everywhere]);
  const authors = [filters.author, ...rows.map((row) => row.author), ...(options?.people ?? [])];
  const labels = [
    filters.label,
    ...[...rows.flatMap((row) => row.labels), ...(options?.labels ?? [])].map(({ name }) => name),
  ];
  return (
    <>
      {everywhere !== undefined && (
        <Field label="Projects">
          <Select
            label="Projects"
            value={everywhere ? "all" : "this"}
            onChange={(value) => setEverywhere(value === "all")}
            options={[
              ["this", ws.name],
              ["all", "All projects"],
            ]}
          />
        </Field>
      )}
      <Field label="State">
        <Select
          label="State"
          value={filters.state}
          onChange={(state) => update({ state })}
          options={[
            ["open", "Open"],
            ["closed", "Closed"],
            ["merged", "Merged"],
            ["all", "All"],
          ]}
        />
      </Field>
      <Field label="Involvement">
        <Select
          label="Involvement"
          value={filters.involvement}
          onChange={(involvement) => update({ involvement })}
          options={[
            ["all", "Everyone"],
            ["authored", "Opened by me"],
            ["reviewing", "Review requested"],
          ]}
        />
      </Field>
      <Named label="Author" any="Anyone" names={authors} pick={(author) => update({ author })} />
      <Named label="Label" any="Any" names={labels} pick={(label) => update({ label })} />
      <Field label="Drafts">
        <Select
          label="Drafts"
          value={filters.drafts ?? ""}
          onChange={(drafts) => update({ drafts: drafts || undefined })}
          options={[
            ["", "All"],
            ["only", "Drafts only"],
            ["hide", "Hide drafts"],
          ]}
        />
      </Field>
      <Field label="Review">
        <Select
          label="Review"
          value={filters.review ?? ""}
          onChange={(review) => update({ review: review || undefined })}
          options={[
            ["", "All"],
            ["approved", "Approved"],
            ["changes_requested", "Changes requested"],
            ["required", "Review required"],
            ["none", "No reviews"],
          ]}
        />
      </Field>
      <Field label="Checks">
        <Select
          label="Checks"
          value={filters.checks ?? ""}
          onChange={(checks) => update({ checks: checks || undefined })}
          options={[
            ["", "All"],
            ["success", "Passing"],
            ["failure", "Failing"],
          ]}
        />
      </Field>
      <button onClick={reset}>Reset Filters</button>
    </>
  );
}
const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label>
    {label}
    {children}
  </label>
);
/** The first name is the one that is picked. */
function Named({
  label,
  any,
  names: [picked, ...others],
  pick,
}: {
  label: string;
  any: string;
  names: (string | undefined)[];
  pick: (name?: string) => void;
}) {
  const names = [...new Set([picked, ...others])]
    .filter((name) => !!name)
    .toSorted((a, b) => a!.localeCompare(b!, undefined, { sensitivity: "base" })) as string[];
  return (
    <Field label={label}>
      <Select
        label={label}
        value={picked ?? ""}
        onChange={(name) => pick(name || undefined)}
        options={[["", any], ...names.map((name) => [name, name] as const)]}
      />
    </Field>
  );
}
