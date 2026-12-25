import { useState } from "react";
import { View } from "react-native";
import { Button, kit, Label, Problem } from "./kit";
import { useLoad } from "./load";

/** A list that comes in pages, where each says how to ask for the one after it. */
export function usePages<P extends { next: string | null }>(
  key: string,
  load: (after: string | null) => Promise<P>,
) {
  const first = useLoad(key, () => load(null));
  const [rest, setRest] = useState<{ first: P; pages: P[]; loading: boolean; problem: string }>();
  // Pages after one that was read again could repeat or skip something.
  const now = rest?.first === first.data ? rest : undefined;
  const pages = first.data && [first.data, ...(now?.pages ?? [])];
  const after = pages?.at(-1)?.next;
  function more() {
    const start = first.data;
    if (!start || !after || now?.loading) return;
    const before = now?.pages ?? [];
    setRest({ first: start, pages: before, loading: true, problem: "" });
    const end = (change: { pages?: P[]; problem?: string }) =>
      setRest((was) => (was?.first === start ? { ...was, loading: false, ...change } : was));
    load(after).then(
      (page) => end({ pages: [...before, page] }),
      (error: Error) => end({ problem: error.message }),
    );
  }
  const { loading = false, problem = "" } = now ?? {};
  return { ...first, data: pages, more, rest: { has: !!after, loading, problem } };
}
/** The end of a list that has more. */
export function More({ pages }: { pages: Pick<ReturnType<typeof usePages>, "more" | "rest"> }) {
  const { has, loading, problem } = pages.rest;
  if (problem)
    return (
      <View style={kit.page}>
        <Problem>{problem}</Problem>
        <Button onPress={pages.more}>Try again</Button>
      </View>
    );
  return has && loading ? <Label style={kit.empty}>Loading more…</Label> : null;
}
