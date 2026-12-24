// Follows the annotation tools of T3 Code's PickPreload.
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  Eraser,
  GripHorizontal,
  MousePointer2,
  Pencil,
  SlidersHorizontal,
  SquareDashedMousePointer,
  X,
} from "lucide-react";
import type { Attachment } from "../../../packages/protocol";
import {
  markupPrompt,
  type Box,
  type BrowserTab,
  type Marks,
  type MarkStep,
  type Markup as Read,
  type Size,
} from "../../../packages/browser/types";
import { browser } from "./client";
import { StylePanel } from "./StylePanel";

type Point = { x: number; y: number };
type Shape = { region: Box } | { drawing: Point[] };
const tools = [
  { tool: "select", key: "V", label: "Select elements", icon: MousePointer2 },
  { tool: "region", key: "R", label: "Mark a region or what is in it", icon: SquareDashedMousePointer },
  { tool: "draw", key: "D", label: "Draw", icon: Pencil },
  { tool: "erase", key: "E", label: "Remove a mark", icon: Eraser },
] as const;
const lineWidth = 4;
const gap = 8;

const isRegion = (shape: Shape) => "region" in shape;
function boxOf(shape: Shape): Box {
  if (isRegion(shape)) return shape.region;
  const xs = shape.drawing.map(({ x }) => x);
  const ys = shape.drawing.map(({ y }) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
const between = (a: Point, b: Point): Box => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});
const holds = ({ x, y, width, height }: Box, at: Point) =>
  at.x >= x && at.x <= x + width && at.y >= y && at.y <= y + height;
const inside = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));
const count = (number: number, name: string) =>
  number ? [`${number} ${name}${number === 1 ? "" : "s"}`] : [];

/** The picture of the marked part with the marks on it. */
async function draw({ image, area, elements }: Read, shapes: Shape[], color: string) {
  if (!image) return;
  const picture = new Image();
  picture.src = image;
  await picture.decode();
  const canvas = document.createElement("canvas");
  canvas.width = picture.naturalWidth;
  canvas.height = picture.naturalHeight;
  const context = canvas.getContext("2d")!;
  context.drawImage(picture, 0, 0);
  const scale = canvas.width / area.width;
  context.scale(scale, scale);
  context.translate(-area.x, -area.y);
  context.strokeStyle = context.fillStyle = color;
  context.lineJoin = context.lineCap = "round";
  const frame = ({ x, y, width, height }: Box) => context.strokeRect(x, y, width, height);
  context.lineWidth = 2;
  // One element fills its picture, so an outline would only cover its edge.
  if (elements.length + shapes.length > 1)
    elements.forEach(({ box }, index) => {
      frame(box);
      context.font = "600 11px sans-serif";
      const number = String(index + 1);
      const width = context.measureText(number).width + 8;
      // It sits on the corner, where it hides the least of the element.
      context.fillRect(box.x - 8, box.y - 8, width, 16);
      context.fillStyle = "#fff";
      context.fillText(number, box.x - 4, box.y + 4);
      context.fillStyle = color;
    });
  for (const shape of shapes) {
    if (isRegion(shape)) {
      frame(shape.region);
      continue;
    }
    context.lineWidth = lineWidth;
    context.beginPath();
    for (const { x, y } of shape.drawing) context.lineTo(x, y);
    context.stroke();
    context.lineWidth = 2;
  }
  return canvas.toDataURL("image/webp", 0.92);
}

async function asAttachment(read: Read, shapes: Shape[], comment: string, color: string) {
  const { elements } = read;
  const regions = shapes.filter(isRegion).map(boxOf);
  const drawings = shapes.filter((shape) => !isRegion(shape)).map(boxOf);
  const [only] = elements;
  const name =
    elements.length + shapes.length === 1 && only
      ? [only.tag, only.text.replace(/\s+/g, " ").slice(0, 40).trim()].filter(Boolean).join(" · ")
      : [
          ...count(elements.length, "element"),
          ...count(regions.length, "region"),
          ...count(drawings.length, "drawing"),
        ].join(", ");
  return {
    name,
    text: markupPrompt(read, comment, { regions, drawings }),
    image: await draw(read, shapes, color),
    ...(comment ? { comment } : {}),
  } satisfies Attachment;
}

/** Marks up the page for the agent. It lies over the picture, so the page itself gets no input. */
export function Markup({
  tab,
  room,
  page,
  fit,
  painted,
  attach,
  close,
}: {
  tab: BrowserTab;
  room: Size;
  page: Size;
  /** Pixels of the window for one of the page. */
  fit: number;
  /** Called with every new picture, since the marked elements can have moved. */
  painted: RefObject<(() => void) | null>;
  attach: (attachment: Attachment) => void;
  close: () => void;
}) {
  const { id } = tab;
  const [tool, setTool] = useState<(typeof tools)[number]["tool"]>("select");
  const [{ marks, hover, styles }, setMarks] = useState<Marks>({ marks: [] });
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [drag, setDrag] = useState<Point[]>([]);
  const [comment, write] = useState("");
  const [styling, setStyling] = useState(false);
  const [reading, setReading] = useState(false);
  const [card, measure] = useState<Size>({ width: 0, height: 0 });
  /** Where the user put the card. Until then it stays beside the marks. */
  const [placed, place] = useState<Point>();
  const grip = useRef<Point>(null);
  const root = useRef<HTMLDivElement>(null);
  const layer = useRef<SVGSVGElement>(null);
  const editor = useRef<HTMLFormElement>(null);
  const at = useRef<Point>(undefined);
  const looking = useRef({ now: false, again: false });
  const step = (step: MarkStep) => browser.send({ type: "mark", tab: id, step });
  function look() {
    if (looking.current.now) return void (looking.current.again = true);
    looking.current = { now: true, again: false };
    step({ do: "look", at: at.current });
  }

  const marked = useEffectEvent((next: Marks | null) => {
    if (!next) return close();
    const { again } = looking.current;
    looking.current = { now: false, again: false };
    setMarks(next);
    if (next.region) setShapes((old) => [...old, { region: next.region! }]);
    if (again) look();
  });
  const finish = useEffectEvent(async (read: Read) => {
    const color = getComputedStyle(layer.current!).color;
    attach(await asAttachment(read, shapes, comment.trim(), color));
    close();
  });
  useEffect(() => {
    const stop = browser.listen((event) => {
      if (event.type === "marks" && event.tab === id) marked(event.marks);
      if (event.type === "markup" && event.tab === id) void finish(event.markup);
      if (event.type === "error") setReading(false);
    });
    step({ do: "start" });
    root.current!.focus({ preventScroll: true });
    return () => {
      stop();
      step({ do: "end" });
    };
  }, [id]);
  const moved = useEffectEvent(look);
  useEffect(() => {
    painted.current = () => moved();
    return () => void (painted.current = null);
  }, [painted]);
  useLayoutEffect(() => {
    const { offsetWidth: width = 0, offsetHeight: height = 0 } = editor.current ?? {};
    if (width !== card.width || height !== card.height) measure({ width, height });
  });

  const left = (room.width - page.width * fit) / 2;
  const top = (room.height - page.height * fit) / 2;
  const boxes = [...marks, ...shapes.map(boxOf)];
  const any = boxes.length > 0;
  function beside(): Point {
    const x = left + Math.min(...boxes.map((box) => box.x)) * fit;
    const above = top + Math.min(...boxes.map((box) => box.y)) * fit - gap - card.height;
    const below = top + Math.max(...boxes.map((box) => box.y + box.height)) * fit + gap;
    return { x, y: below + card.height + gap > room.height && above > 48 ? above : below };
  }
  const wanted = placed ?? beside();
  const spot = {
    x: inside(wanted.x, gap, Math.max(gap, room.width - card.width - gap)),
    y: inside(wanted.y, gap, Math.max(gap, room.height - card.height - gap)),
  };

  function point(e: PointerEvent): Point {
    const box = layer.current!.getBoundingClientRect();
    return {
      x: inside((e.clientX - box.left) / fit, 0, page.width),
      y: inside((e.clientY - box.top) / fit, 0, page.height),
    };
  }
  function down(e: PointerEvent<SVGSVGElement>) {
    if (e.button) return;
    // The comment keeps the focus while more is marked.
    e.preventDefault();
    if (!root.current!.contains(document.activeElement)) root.current!.focus({ preventScroll: true });
    const from = point(e);
    if (tool === "select") return step({ do: "toggle", ...from, more: e.shiftKey });
    if (tool === "erase") {
      const mark = marks.findLast((mark) => holds(mark, from));
      if (mark) return step({ do: "drop", id: mark.id });
      const near = lineWidth / fit;
      const hit = shapes.findLastIndex((shape) =>
        isRegion(shape)
          ? holds(shape.region, from)
          : shape.drawing.some(({ x, y }) => Math.hypot(x - from.x, y - from.y) < near * 4),
      );
      return setShapes(shapes.filter((_, index) => index !== hit));
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag([from]);
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    const to = point(e);
    if (drag.length) return setDrag((old) => [...(tool === "region" ? old.slice(0, 1) : old), to]);
    at.current = tool === "select" ? to : undefined;
    if (tool === "select") look();
  }
  function up() {
    setDrag([]);
    if (drag.length < 2) return;
    if (tool === "draw") return setShapes([...shapes, { drawing: drag }]);
    const area = between(drag[0], drag[1]);
    if (area.width > 4 && area.height > 4) step({ do: "area", area });
  }
  function leave() {
    at.current = undefined;
    look();
  }
  function choose(next: typeof tool) {
    setTool(next);
    leave();
  }
  function keys(e: KeyboardEvent) {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    const typing = (e.target as Element).closest("input, textarea");
    const picked = tools.find(({ key }) => key === e.key.toUpperCase());
    if (e.key === "Escape") close();
    else if (picked && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) choose(picked.tool);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  function send() {
    if (reading || !any) return;
    setReading(true);
    browser.send({ type: "markup", tab: id, areas: shapes.map(boxOf) });
  }
  const line = (points: Point[]) => points.map(({ x, y }) => `${x * fit},${y * fit}`).join(" ");
  const rect = ({ x, y, width, height }: Box) => ({
    x: x * fit,
    y: y * fit,
    width: width * fit,
    height: height * fit,
  });
  return (
    <div className="wb-markup" ref={root} tabIndex={-1} onKeyDown={keys}>
      <svg
        ref={layer}
        className="wb-marks"
        role="application"
        aria-label="Page to mark up"
        style={{ left, top, width: page.width * fit, height: page.height * fit }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerLeave={leave}
        onContextMenu={(e) => e.preventDefault()}
      >
        {tool === "select" && hover && <rect data-hover="" {...rect(hover)} />}
        {marks.map((mark, index) => (
          <g key={mark.id}>
            <rect {...rect(mark)} />
            <text x={mark.x * fit + 4} y={Math.max(12, mark.y * fit - 5)}>
              {marks.length > 1 && index + 1 + " "}
              {mark.label}
            </text>
          </g>
        ))}
        {shapes.map((shape, index) =>
          isRegion(shape) ? (
            <rect key={index} {...rect(shape.region)} />
          ) : (
            <polyline key={index} strokeWidth={lineWidth * fit} points={line(shape.drawing)} />
          ),
        )}
        {drag.length > 1 &&
          (tool === "region" ? (
            <rect data-hover="" {...rect(between(drag[0], drag[1]))} />
          ) : (
            <polyline strokeWidth={lineWidth * fit} points={line(drag)} />
          ))}
      </svg>
      <div className="wb-tools popup" role="toolbar" aria-label="Mark up">
        {tools.map(({ tool: name, key, label, icon: Icon }) => (
          <button
            key={name}
            aria-label={label}
            data-tip={`${label} (${key})`}
            aria-pressed={tool === name}
            className={tool === name ? "selected" : ""}
            onClick={() => choose(name)}
          >
            <Icon />
          </button>
        ))}
        <button aria-label="Stop marking up" data-tip="Stop marking up (Esc)" onClick={close}>
          <X />
        </button>
      </div>
      {any && (
        <form
          ref={editor}
          className="wb-note popup"
          aria-label="What to change"
          style={{ left: spot.x, top: spot.y, maxHeight: room.height - 2 * gap }}
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          {styling && (
            <div
              className="wb-note-grip"
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                grip.current = { x: e.clientX - spot.x, y: e.clientY - spot.y };
              }}
              onPointerMove={(e) => {
                const from = grip.current;
                if (from) place({ x: e.clientX - from.x, y: e.clientY - from.y });
              }}
              onLostPointerCapture={() => (grip.current = null)}
            >
              <GripHorizontal />
            </div>
          )}
          <textarea
            autoFocus
            rows={1}
            aria-label="Comment"
            placeholder="Describe the change…"
            maxLength={4000}
            value={comment}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              send();
            }}
          />
          {styling && styles && (
            <StylePanel
              key={marks.map((mark) => mark.id).join()}
              styles={styles}
              change={(property, value) => step({ do: "style", property, value })}
            />
          )}
          <div className="row">
            <button
              type="button"
              data-tip
              aria-label="Styles"
              aria-expanded={styling}
              className={styling ? "selected" : ""}
              disabled={!marks.length}
              onClick={() => {
                // The element changes its size with its styles, and the card should not follow it.
                place(styling ? undefined : spot);
                setStyling(!styling);
              }}
            >
              <SlidersHorizontal />
            </button>
            <span className="fill" />
            <button className="primary" disabled={reading}>
              {reading ? "Capturing…" : "Attach"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
