import { useLayoutEffect, useState, type RefObject } from "react";
import { Columns2, Rows2, WrapText } from "lucide-react";
import type { PreferencePatch, Preferences } from "../../../packages/preferences";
import { automaticLayout, observeDiffWidth, type AutomaticLayout } from "./layout";

// W Code stores manual wrapping on the live text model. A working tree
// buffer open in an ordinary tab can outlive the preview that toggled it.
const bufferWrap = new WeakMap<object, boolean>();

/** How the diffs in `pane` are laid out, and the buttons that change it. */
export function useDiffLayout(
  pane: RefObject<HTMLElement | null>,
  { diffLayout: mode, wrapDiff }: Pick<Preferences, "diffLayout" | "wrapDiff">,
  save: (patch: PreferencePatch) => void,
  buffer?: object,
) {
  const [layout, setLayout] = useState<AutomaticLayout>();
  const [wasStacked, setWasStacked] = useState(false);
  const [wrapSplit, setWrapSplit] = useState(() => buffer && bufferWrap.get(buffer));
  const split = mode === "split" || (mode === "auto" && layout === "wide");
  // W Code turns off both wrap overrides when the original editor is hidden.
  // Restoring it leaves the second override off until the next diff opens.
  const wrapOriginal = wrapSplit ?? (wrapDiff && !wasStacked);
  const wrapModified = wrapSplit ?? wrapDiff;
  useLayoutEffect(() => {
    if (mode !== "auto") return;
    setLayout(undefined);
    return observeDiffWidth(pane.current!, (width, start) => {
      setLayout((previous) => automaticLayout(previous, width, start));
    });
  }, [mode]);
  useLayoutEffect(() => {
    if (mode === "stacked" || (mode === "auto" && layout && !split)) setWasStacked(true);
  }, [mode, layout, split]);
  function chooseMode(value: Preferences["diffLayout"]) {
    if (value === "auto" && layout === "temporary") setLayout("wide");
    save({ diffLayout: value });
  }
  const tools = (
    <>
      <button
        aria-pressed={mode === "auto"}
        data-tip="Automatic diff view"
        onClick={() => chooseMode("auto")}
      >
        Auto
      </button>
      <button
        aria-pressed={mode === "stacked"}
        data-tip
        aria-label="Stacked diff view"
        onClick={() => chooseMode("stacked")}
      >
        <Rows2 />
      </button>
      <button
        aria-pressed={mode === "split"}
        data-tip
        aria-label="Split diff view"
        onClick={() => chooseMode("split")}
      >
        <Columns2 />
      </button>
      {split && (
        <button
          aria-pressed={wrapModified}
          data-tip
          aria-label="Wrap split lines"
          onClick={() => {
            if (buffer) bufferWrap.set(buffer, !wrapModified);
            setWrapSplit(!wrapModified);
          }}
        >
          <WrapText />
        </button>
      )}
    </>
  );
  return { split, wrapOriginal, wrapModified, tools };
}
