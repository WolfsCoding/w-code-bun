import { use, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, Text, View } from "react-native";
import { press } from "./kit";
import { ReducedMotion } from "./Screen";
import { color } from "./theme";

/** `run` of the first one also answers a swipe over most of the row. */
export type SwipeAction = { title: string; run: () => void };

const WIDTH = 92;
/** Closes the row that is open, since one at a time is. */
let closeOther = () => {};

/** A row whose actions come out when it is swiped to the left, as in T3 Code's thread list. */
export function Swipe({ actions, children }: { actions: SwipeAction[]; children: ReactNode }) {
  const reduced = useRef(true);
  reduced.current = use(ReducedMotion);
  const [x] = useState(() => new Animated.Value(0));
  const [isOpen, setOpen] = useState(false);
  const width = useRef(0);
  const start = useRef(0);
  const latest = useRef(actions);
  latest.current = actions;
  const { settle, close, pan } = useMemo(() => {
    const settle = (to: number) => {
      start.current = to;
      if (reduced.current) x.setValue(to);
      else Animated.timing(x, { toValue: to, duration: 160, useNativeDriver: false }).start();
      setOpen(to !== 0);
      if (to) {
        if (closeOther !== close) closeOther();
        closeOther = close;
      }
    };
    const close = () => settle(0);
    const pan = PanResponder.create({
      // Up and down belongs to the list, and a tap to the row.
      onMoveShouldSetPanResponder: (_, { dx, dy }) =>
        latest.current.length > 0 &&
        Math.abs(dx) > 12 &&
        Math.abs(dx) > Math.abs(dy) * 1.5 &&
        (dx < 0 || start.current < 0),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, { dx }) => x.setValue(Math.min(0, start.current + dx)),
      onPanResponderRelease(_, { dx, vx }) {
        const room = latest.current.length * WIDTH;
        const at = start.current + dx;
        if (width.current && -at > Math.max(room + 44, width.current * 0.58)) {
          settle(0);
          latest.current[0].run();
        } else settle(at < -room / 2 || (vx < -0.3 && at < -20) ? -room : 0);
      },
      onPanResponderTerminate: () => settle(0),
    });
    return { settle, close, pan };
  }, [x]);
  useEffect(
    () => () => {
      if (closeOther === close) closeOther = () => {};
    },
    [close],
  );
  return (
    <View
      style={styles.all}
      onLayout={({ nativeEvent }) => (width.current = nativeEvent.layout.width)}
      {...pan.panHandlers}
    >
      {/* Drawn only while it shows, so that nothing hidden takes the focus of a screen reader. */}
      <Animated.View
        aria-hidden={!isOpen}
        style={[
          styles.actions,
          { opacity: x.interpolate({ inputRange: [-1, 0], outputRange: [1, 0] }) },
        ]}
      >
        {[...actions].reverse().map(({ title, run }, i) => (
          <Pressable
            key={title}
            role="button"
            disabled={!isOpen}
            style={press([styles.action, i === actions.length - 1 && styles.first])}
            onPress={() => {
              settle(0);
              run();
            }}
          >
            <Text style={styles.word} numberOfLines={1}>
              {title}
            </Text>
          </Pressable>
        ))}
      </Animated.View>
      <Animated.View style={[styles.row, { transform: [{ translateX: x }] }]}>
        {children}
        {isOpen && <Pressable aria-label="Close" style={StyleSheet.absoluteFill} onPress={close} />}
      </Animated.View>
    </View>
  );
}
const styles = StyleSheet.create({
  all: { overflow: "hidden" },
  row: { backgroundColor: color.bg },
  actions: { ...StyleSheet.absoluteFill, flexDirection: "row", justifyContent: "flex-end" },
  action: {
    width: WIDTH,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.raised,
  },
  first: { backgroundColor: color.button },
  word: { color: "#fff", fontSize: 14, fontWeight: "500" },
});
