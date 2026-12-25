// Follows T3 Code's ThreadPreviewMiniPlayer.
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { AppWindow, Maximize2, Video, X } from "@w-code/icons";
import { useBrowserState } from "./client";
import { nameOf } from "./BrowserPane";
import { useRecording } from "./recording";
import { pageRoom, Surface } from "./Surface";
import "./browser.css";

const gap = 10;
const header = 32;
const least = 200;
type Place = { x: number; y: number; width: number };
/** Where the user left it, for the next page and thread. Null is the corner it starts in. */
let left: Place | null = null;

/** The shown page over the conversation. It keeps its size and is only drawn smaller. */
export function FloatingPage({
  thread,
  expand,
  popOut,
  close,
}: {
  thread: string;
  expand: () => void;
  popOut?: () => void;
  close: () => void;
}) {
  const { threads } = useBrowserState(true);
  const state = threads[thread];
  const tab = state?.tabs.find((tab) => tab.id === state.active);
  const card = useRef<HTMLElement>(null);
  const [space, measure] = useState<{ width: number; height: number; top: number }>();
  const [wanted, place] = useState(left);
  const drag = useRef<{ from: Place; x: number; y: number; side: -1 | 0 | 1 }>(null);
  const [recording, record] = useRecording();
  const shown = !!tab?.url;
  useLayoutEffect(() => {
    if (!shown) return;
    const pane = card.current!.parentElement!;
    const observer = new ResizeObserver(() => {
      const top = parseFloat(getComputedStyle(pane).getPropertyValue("--pane-header")) || 0;
      measure({ width: pane.clientWidth, height: pane.clientHeight, top });
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [shown]);
  if (!tab || !shown) return null;

  const page = tab.viewport ?? pageRoom();
  const shape = page.width / page.height;
  const inside = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));
  function fit(place: Place | null): Place {
    const { width: across, height: down, top } = space!;
    const most = Math.min(across - 2 * gap, (down - top - 2 * gap - header) * shape);
    const width = inside(place?.width ?? Math.min(320, 320 * shape), Math.min(least, most), most);
    const height = width / shape + header;
    return {
      width,
      x: inside(place?.x ?? across, gap, across - width - gap),
      y: inside(place?.y ?? 0, top + gap, down - height - gap),
    };
  }
  const at = space && fit(wanted);
  const grab = (side: -1 | 0 | 1) => ({
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button || !at || (e.target as Element).closest("button")) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { from: at, x: e.clientX, y: e.clientY, side };
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      if (!drag.current) return;
      const { from, x, y, side } = drag.current;
      const by = { x: e.clientX - x, y: e.clientY - y };
      if (!side) left = fit({ ...from, x: from.x + by.x, y: from.y + by.y });
      else {
        // The other edge stays where it is.
        const edge = side < 0 ? from.x + from.width - gap : space!.width - gap - from.x;
        const width = fit({ ...from, width: Math.min(from.width + side * by.x, edge) }).width;
        left = fit({ ...from, width, x: side < 0 ? from.x + from.width - width : from.x });
      }
      place(left);
    },
    onLostPointerCapture: () => (drag.current = null),
  });
  const waits = tab.error || tab.dialog || tab.files || state.ask;
  return (
    <section
      ref={card}
      className="wb-float"
      aria-label="Floating page"
      style={at ? { left: at.x, top: at.y, width: at.width } : { visibility: "hidden" }}
    >
      <div className="row" {...grab(0)}>
        <span className="clip fill">{nameOf(tab)}</span>
        {recording && (
          <button
            data-tip
            aria-label="Stop recording"
            className="wb-recording"
            onClick={() => record(false)}
          >
            <Video />
          </button>
        )}
        <button data-tip aria-label="Open in the panel" onClick={expand}>
          <Maximize2 />
        </button>
        {popOut && (
          <button data-tip aria-label="Open in its own window" onClick={popOut}>
            <AppWindow />
          </button>
        )}
        <button data-tip aria-label="Close floating page" onClick={close}>
          <X />
        </button>
      </div>
      <div className="wb-float-page" style={{ height: at && at.width / shape }}>
        <Surface
          key={tab.id}
          tab={tab}
          agent={!!state.agent}
          focusRequest={0}
          recording={recording}
          recorded={() => record(false)}
          floating
        />
        {waits && (
          <button className="wb-float-waits" onClick={expand}>
            {tab.error ? "This page did not open" : "This page waits for you"}
          </button>
        )}
      </div>
      <i data-side="left" {...grab(-1)} />
      <i data-side="right" {...grab(1)} />
    </section>
  );
}
