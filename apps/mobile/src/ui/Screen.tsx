import { createContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { color } from "./theme";

export const ReducedMotion = createContext(true);

export function Screen({ depth, children }: { depth: number; children: ReactNode }) {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let pending = true;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
      pending = false;
      setReduced(value);
    });
    AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (pending) setReduced(value);
    });
    return () => {
      pending = false;
      subscription.remove();
    };
  }, []);

  // Only a push or a pop moves the screen. Refreshes and route replacements stay put.
  const previous = useRef(depth);
  const [offset] = useState(() => new Animated.Value(0));
  useLayoutEffect(() => {
    const direction = Math.sign(depth - previous.current);
    previous.current = depth;
    if (reduced || !direction) {
      offset.setValue(0);
      return;
    }
    offset.setValue(direction * 12);
    const slide = Animated.timing(offset, {
      toValue: 0,
      easing: Easing.out(Easing.cubic),
      duration: 180,
      useNativeDriver: Platform.OS !== "web",
    });
    slide.start();
    return () => slide.stop();
  }, [depth, reduced, offset]);

  return (
    <ReducedMotion value={reduced}>
      <SafeAreaView style={{ flex: 1, backgroundColor: color.bar }}>
        <Animated.View
          style={{
            flex: 1,
            transform: [{ translateX: offset }],
            opacity: offset.interpolate({ inputRange: [-12, 0, 12], outputRange: [0.65, 1, 0.65] }),
          }}
        >
          {children}
        </Animated.View>
      </SafeAreaView>
    </ReducedMotion>
  );
}
