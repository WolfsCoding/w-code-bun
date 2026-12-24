import { useState } from "react";

/**
 * Whether the side panel covers the editor. `middle` is what the editor shows: anything opened
 * there brings it back, and so does another thread until this one is selected again.
 */
export function useMaximized(middle: readonly unknown[]) {
  const [covered, cover] = useState<readonly unknown[]>();
  const maximized = !!covered && covered.every((shown, i) => shown === middle[i]);
  return [maximized, () => cover(maximized ? undefined : middle)] as const;
}
