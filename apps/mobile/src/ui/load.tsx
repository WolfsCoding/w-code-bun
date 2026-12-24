import { useEffect, useRef, useState } from "react";
import { FlatList, View } from "react-native";
import { Button, kit, Label, Problem } from "./kit";

export type Load<T> = {
  data?: T;
  problem: string;
  loading: boolean;
  /** Asks again, and keeps what is there until the answer comes. */
  reload: () => void;
};
/** Asks a computer for something, again whenever `key` names something else. */
export function useLoad<T>(key: string, load: () => Promise<T>): Load<T> {
  const [state, setState] = useState<{ key: string; data?: T; problem: string; loading: boolean }>();
  const [round, setRound] = useState(0);
  useEffect(() => {
    let isOver = false;
    const end = (change: { data?: T; problem: string }) => {
      if (!isOver) setState((now) => ({ ...(now?.key === key && now), key, loading: false, ...change }));
    };
    setState((now) => ({ ...(now?.key === key ? now : { key }), problem: "", loading: true }));
    load().then(
      (data) => end({ data, problem: "" }),
      (error: Error) => end({ problem: error.message }),
    );
    return () => {
      isOver = true;
    };
  }, [key, round]);
  const { data, problem = "", loading = true } = state?.key === key ? state : {};
  return { data, problem, loading, reload: () => setRound((round) => round + 1) };
}
/** What stands in place of something that is not there yet, or could not be read. */
export function Waiting({ load }: { load: Load<unknown> }) {
  if (load.problem)
    return (
      <View style={kit.page}>
        <Problem>{load.problem}</Problem>
        <Button onPress={load.reload}>Try again</Button>
      </View>
    );
  return load.data === undefined ? <Label style={kit.empty}>Loading…</Label> : null;
}

/** The value once it stayed the same for a moment, so that not every letter asks the computer. */
export function useSettled<T>(value: T, wait = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(() => value), wait);
    return () => clearTimeout(timer);
  }, [value, wait]);
  return settled;
}

/** Props for a list that opens at one of its rows, whose heights are only known once drawn. */
export function useStart<T>(index: number | undefined, isReady: boolean) {
  const ref = useRef<FlatList<T>>(null);
  const go = (index: number) =>
    ref.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
  // Once, so that rows which arrive later do not take the user back.
  useEffect(() => {
    if (isReady && index !== undefined) go(index);
  }, [isReady]);
  return {
    ref,
    onScrollToIndexFailed(far: { index: number; averageItemLength: number }) {
      // Going near draws the rows between here and there.
      ref.current?.scrollToOffset({ offset: far.averageItemLength * far.index, animated: false });
      setTimeout(() => go(far.index), 50);
    },
  };
}
