import { useState } from "react";
import { FlatList, View as Box } from "react-native";
import { defaults, pullRef, type PullFilters } from "../../../../packages/pulls/model";
import type { Place } from "../core/places";
import type { Phone } from "../core/phone";
import { isBad, statusOf } from "../core/pulls";
import { kit, Label, Problem, Row, type Choice } from "../ui/kit";
import { useSettled, Waiting } from "../ui/load";
import { More, usePages } from "../ui/pages";
import { color } from "../ui/theme";
import { Choices, FilterButton, PlacePage, SearchBar, titleOf } from "./Place";
import { ago } from "./Remarks";

type Shown = Pick<PullFilters, "state" | "involvement" | "search">;
/** The filters stay while the app runs, for the way back from a pull request. */
let last: Shown = defaults;
const states: Choice<Shown["state"]>[] = [
  { value: "open", title: "Open" },
  { value: "merged", title: "Merged" },
  { value: "closed", title: "Closed" },
  { value: "all", title: "Any state" },
];
const people: Choice<Shown["involvement"]>[] = [
  { value: "all", title: "Everyone's" },
  { value: "authored", title: "Mine" },
  { value: "reviewing", title: "Waiting for my review" },
];

export function Pulls({ phone }: { phone: Phone }) {
  const [filters, setFilters] = useState(last);
  const change = (part: Partial<Shown>) => setFilters((last = { ...last, ...part }));
  return (
    <PlacePage phone={phone} title="Pull requests">
      {(place) => (
        <>
          <SearchBar
            label="Search pull requests"
            value={filters.search}
            onChange={(search) => change({ search })}
          >
            <FilterButton>
              <Choices choices={states} value={filters.state} onPick={(state) => change({ state })} />
              <Choices
                title="From"
                choices={people}
                value={filters.involvement}
                onPick={(involvement) => change({ involvement })}
              />
            </FilterButton>
          </SearchBar>
          <List phone={phone} place={place} filters={filters} />
        </>
      )}
    </PlacePage>
  );
}
function List({ phone, place, filters }: { phone: Phone; place: Place; filters: Shown }) {
  const { session, root, project } = place;
  const search = useSettled(filters.search.trim());
  const asked: PullFilters = { ...defaults, ...filters, search };
  const pages = usePages(place.key + JSON.stringify(asked), (after) =>
    session.callIn(root, "pulls", asked, after),
  );
  if (!pages.data) return <Waiting load={pages} />;
  return (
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
            {[
              pages.data[0].repository,
              titleOf(states, filters.state),
              titleOf(people, filters.involvement),
            ].join(" · ")}
          </Label>
          <Problem>{pages.problem}</Problem>
        </Box>
      }
      ListEmptyComponent={<Label style={kit.empty}>No pull requests match.</Label>}
      ListFooterComponent={<More pages={pages} />}
      renderItem={({ item }) => {
        const status = statusOf(item);
        return (
          <Row
            title={item.title}
            detail={
              <Label style={kit.small} lines={1}>
                {`#${item.number} · `}
                <Label style={[kit.small, isBad(status) && { color: color.negative }]}>{status}</Label>
                {` · ${item.author} · ${ago(item.updatedAt)}`}
              </Label>
            }
            onPress={() =>
              phone.go({ name: "pull", host: session.computer.id, project, ref: pullRef(item) })
            }
          />
        );
      }}
    />
  );
}
