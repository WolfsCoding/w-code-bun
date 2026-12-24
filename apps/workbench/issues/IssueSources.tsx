import { BookMarked, ChevronDown } from "lucide-react";
import { sameScope, type IssuePage, type IssueSource } from "../../../packages/issues/types";
import { useWorkspace } from "../app/workspace";
import { Failure, Pop, useRead } from "./common";

function Choices({ source, choose }: { source?: IssueSource; choose: (source?: IssueSource) => void }) {
  const ws = useWorkspace();
  const { data, error, refresh } = useRead("", () => ws.call("issueSources"));
  return (
    <>
      <button aria-pressed={!source} onClick={() => choose()}>
        This repository
      </button>
      {error && <Failure message={error} retry={refresh} />}
      {!data && !error && <p>Loading…</p>}
      {data?.map((item) => (
        <button
          key={item.host + "/" + item.repository}
          aria-pressed={!!source && sameScope(source, item)}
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
/** Shows where the issues come from, and picks a Linear team or Jira project instead. */
export function IssueSources({
  page,
  source,
  choose,
}: {
  page?: IssuePage;
  source?: IssueSource;
  choose: (source?: IssueSource) => void;
}) {
  const place = source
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
          source={source}
          choose={(next) => {
            choose(next);
            close();
          }}
        />
      )}
    </Pop>
  );
}
