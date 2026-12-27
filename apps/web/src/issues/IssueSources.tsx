import { BookMarked, ChevronDown } from "@w-code/icons";
import { sameScope, type IssuePage, type IssueSource } from "@w-code/issues/types";
import { useWorkspace } from "../app/workspace";
import { Failure, Pop, useRead } from "./common";

type Props = {
  source?: IssueSource;
  /** Undefined where there is only one project. */
  everywhere?: boolean;
  choose: (source?: IssueSource, everywhere?: boolean) => void;
};
function Choices({ source, everywhere, choose }: Props) {
  const ws = useWorkspace();
  const { data, error, refresh } = useRead("", () => ws.call("issueSources"));
  return (
    <>
      {everywhere !== undefined && (
        <button aria-pressed={everywhere} onClick={() => choose(source, true)}>
          All projects
        </button>
      )}
      <button aria-pressed={!everywhere && !source} onClick={() => choose()}>
        This repository
      </button>
      {error && <Failure message={error} retry={refresh} />}
      {!data && !error && <p>Loading…</p>}
      {data?.map((item) => (
        <button
          key={item.host + "/" + item.repository + (item.account ?? "")}
          aria-pressed={!everywhere && !!source && sameScope(source, item)}
          onClick={() => choose(item)}
        >
          <span className="clip">{item.name}</span>
          <small className="fill clip">{item.service}</small>
        </button>
      ))}
      {data?.length === 0 && (
        <p>Sign in to Linear or Jira in Settings, Source control & issues, to show their issues here.</p>
      )}
    </>
  );
}
/** Shows where the issues come from, and picks all projects, a Linear team or a Jira project. */
export function IssueSources({ page, choose, ...current }: Props & { page?: IssuePage }) {
  const { source, everywhere } = current;
  const place = everywhere
    ? ["All projects"]
    : source
      ? [source.service, source.name]
      : page && [page.service, page.host ?? "github.com", page.repository];
  return (
    <Pop
      label="Choose where issues come from"
      buttonClass="is-tracker row"
      start
      trigger={
        <>
          <BookMarked />
          <span className="clip">{place?.join(" · ") ?? "This repository"}</span>
          <ChevronDown />
        </>
      }
    >
      {(close) => (
        <Choices
          {...current}
          choose={(...next) => {
            choose(...next);
            close();
          }}
        />
      )}
    </Pop>
  );
}
