import { useState } from "react";
import { FlatList, StyleSheet, TextInput, View as Box } from "react-native";
import {
  defaultFilters,
  issueName,
  issueRef,
  issueScope,
  sameScope,
  type IssueFilters,
  type IssueRef,
  type IssueScope,
} from "../../../../packages/issues/types";
import { changeDraft, dropDraft } from "../core/drafts";
import type { Place } from "../core/places";
import type { Phone } from "../core/phone";
import { Button, Field, kit, Label, Problem, Row, Sheet, useWork, type Choice } from "../ui/kit";
import { useLoad, useSettled, Waiting } from "../ui/load";
import { More, usePages } from "../ui/pages";
import { color } from "../ui/theme";
import { useDraft } from "./Attach";
import { Choices, FilterButton, PlacePage, SearchBar, titleOf } from "./Place";
import { ago } from "./Remarks";

type Shown = Pick<IssueFilters, "status" | "who" | "q">;
/** The filters stay while the app runs, for the way back from an issue. */
let last: Shown = defaultFilters;
/** The team or project of a tracker that is shown instead of the repository's issues, by place. */
const scopes = new Map<string, IssueScope | undefined>();
const states: Choice<Shown["status"]>[] = [
  { value: "open", title: "Open" },
  { value: "closed", title: "Closed" },
  { value: "all", title: "Any state" },
];
const people: Choice<Shown["who"]>[] = [
  { value: "all", title: "Everyone's" },
  { value: "assigned", title: "Assigned to me" },
  { value: "authored", title: "Opened by me" },
  { value: "mentioned", title: "Mentioning me" },
];

export function Issues({ phone }: { phone: Phone }) {
  const [filters, setFilters] = useState(last);
  const change = (part: Partial<Shown>) => setFilters((last = { ...last, ...part }));
  return (
    <PlacePage phone={phone} title="Issues">
      {(place) => <List phone={phone} place={place} filters={filters} change={change} />}
    </PlacePage>
  );
}
function List(props: {
  phone: Phone;
  place: Place;
  filters: Shown;
  change: (part: Partial<Shown>) => void;
}) {
  const { phone, place, filters, change } = props;
  const { session, root, project, key } = place;
  const [scope, setScope] = useState(scopes.get(key));
  const [writes, setWrites] = useState(false);
  const q = useSettled(filters.q.trim());
  const asked: IssueFilters = { ...defaultFilters, ...filters, q };
  const pages = usePages(key + JSON.stringify([asked, scope]), (after) =>
    session.callIn(root, "issueList", asked, after, scope),
  );
  const first = pages.data?.[0];
  const open = (issue: IssueRef) =>
    phone.go({ name: "issue", host: session.computer.id, project, ref: issueRef(issue) });
  return (
    <>
      <SearchBar label="Search issues" value={filters.q} onChange={(q) => change({ q })}>
        <FilterButton>
          <Choices choices={states} value={filters.status} onPick={(status) => change({ status })} />
          <Choices title="From" choices={people} value={filters.who} onPick={(who) => change({ who })} />
          <Sources
            place={place}
            scope={scope}
            pick={(next) => {
              scopes.set(key, next);
              setScope(next);
            }}
          />
        </FilterButton>
      </SearchBar>
      {pages.data && first ? (
        <FlatList
          data={pages.data.flatMap(({ rows }) => rows)}
          keyExtractor={(row) => row.url}
          refreshing={pages.loading}
          onRefresh={pages.reload}
          onEndReached={pages.more}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ListHeaderComponent={
            <Box style={kit.caption}>
              <Label style={kit.small}>
                {[first.repository, titleOf(states, filters.status), titleOf(people, filters.who)].join(
                  " · ",
                )}
              </Label>
              <Problem>{pages.problem}</Problem>
            </Box>
          }
          ListEmptyComponent={<Label style={kit.empty}>No issues match.</Label>}
          ListFooterComponent={<More pages={pages} />}
          renderItem={({ item }) => (
            <Row
              title={item.title}
              detail={
                <Label style={kit.small} lines={1}>
                  {[
                    issueName(item),
                    item.state === "OPEN" ? "" : "Closed",
                    ago(item.updatedAt),
                    item.commentCount === 1 ? "1 comment" : item.commentCount + " comments",
                    ...item.labels.map(({ name }) => name),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Label>
              }
              onPress={() => open(item)}
            />
          )}
        />
      ) : (
        <Box style={kit.body}>
          <Waiting load={pages} />
        </Box>
      )}
      {first?.creates && (
        <Box style={styles.bottom}>
          <Button kind="main" onPress={() => setWrites(true)}>
            New issue
          </Button>
        </Box>
      )}
      {writes && first && (
        <NewIssue place={place} scope={first} close={() => setWrites(false)} open={open} />
      )}
    </>
  );
}
/** The Linear teams and Jira projects the computer is signed in to. */
function Sources(props: { place: Place; scope?: IssueScope; pick: (scope?: IssueScope) => void }) {
  const { session, root } = props.place;
  const sources = useLoad(root, () => session.callIn(root, "issueSources"));
  if (!sources.data?.length) return <Problem>{sources.problem}</Problem>;
  return (
    <>
      <Label style={kit.sheetTitle}>Where</Label>
      <Row title="This repository" selected={!props.scope} onPress={() => props.pick()} />
      {sources.data.map((source) => (
        <Row
          key={source.host + "/" + source.repository}
          title={source.name}
          detail={source.service}
          selected={!!props.scope && sameScope(source, props.scope)}
          onPress={() => props.pick(issueScope(source))}
        />
      ))}
    </>
  );
}
function NewIssue(props: {
  place: Place;
  scope: IssueScope;
  close: () => void;
  open: (issue: IssueRef) => void;
}) {
  const { place, scope, close } = props;
  const draft = "issue/" + place.key;
  const { text: body } = useDraft(draft);
  const { text: title } = useDraft(draft + "#title");
  const { busy, problem, run } = useWork();
  return (
    <Sheet title={"New issue in " + scope.repository} close={close}>
      <Box style={kit.form}>
        <Field
          label="Title"
          value={title}
          onChangeText={(text) => changeDraft(draft + "#title", { text })}
          autoFocus
        />
        <TextInput
          aria-label="Description"
          placeholder="Description"
          placeholderTextColor={color.muted}
          value={body}
          onChangeText={(text) => changeDraft(draft, { text })}
          multiline
          style={[kit.input, styles.body]}
        />
        <Problem>{problem}</Problem>
        <Button
          kind="main"
          disabled={busy || !title.trim()}
          onPress={() =>
            run(async () => {
              const issue = { title: title.trim(), body, labels: [] };
              const made = await place.session.callIn(
                place.root,
                "createIssue",
                issueScope(scope),
                issue,
              );
              dropDraft(draft);
              dropDraft(draft + "#title");
              close();
              props.open(made);
            })
          }
        >
          {busy ? "Creating…" : "Create issue"}
        </Button>
      </Box>
    </Sheet>
  );
}
const styles = StyleSheet.create({
  bottom: { padding: 12, width: "100%", maxWidth: 760, alignSelf: "center" },
  body: { minHeight: 140, maxHeight: 260, textAlignVertical: "top" },
});
