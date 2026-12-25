import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Eraser, MoveUpRight, Pencil, Type, Undo2 } from "@w-code/icons";
import {
  arrowPath,
  flatten,
  labelFamily,
  outlineWidth,
  placeLabel,
  strokePath,
  type Label,
  type Line,
  type Mark,
  type Point,
  type Size,
} from "./drawing";
import { Viewer } from "./reply/images";
import "./drawing.css";

const tools = [
  { tool: "draw", key: "d", label: "Draw freehand (D)", Icon: Pencil },
  { tool: "arrow", key: "a", label: "Draw an arrow (A)", Icon: MoveUpRight },
  { tool: "text", key: "t", label: "Add a text label (T)", Icon: Type },
  { tool: "erase", key: "e", label: "Erase a mark (E)", Icon: Eraser },
] as const;
type Tool = (typeof tools)[number]["tool"];

const themeColor = "var(--button)";
const colors = [
  [themeColor, "Theme color"],
  ["#ef4444", "Red"],
  ["#f59e0b", "Orange"],
  ["#22c55e", "Green"],
  ["#ffffff", "White"],
  ["#000000", "Black"],
];
const outlineOf = (color: string) =>
  color === "#000000" || color === themeColor ? "rgb(255 255 255 / 85%)" : "rgb(0 0 0 / 60%)";

/** On the screen. The picture gets as many of its own pixels as that covers. */
const lineWidth = 4;
const labelSize = 20;

function Drawn({ mark }: { mark: Mark }) {
  if ("path" in mark) return <path d={mark.path} stroke={mark.color} strokeWidth={mark.width} />;
  const { x, y, text, color, outline, size } = mark;
  return (
    <text
      {...{ x, y }}
      fill={color}
      stroke={outline}
      strokeWidth={outlineWidth(size)}
      fontFamily={labelFamily}
      fontWeight={600}
      fontSize={size}
      direction="ltr"
    >
      {text}
    </text>
  );
}

/** Draws on a picture of the unsent message, in the place where it was open. */
export function ImageDrawing({
  src,
  name,
  save,
  close,
}: {
  src: string;
  name: string;
  save: (drawn: File) => Promise<void>;
  close: () => void;
}) {
  const [tool, setTool] = useState<Tool>("draw");
  const [color, setColor] = useState(themeColor);
  const [history, setHistory] = useState<Mark[][]>([[]]);
  const [live, setLive] = useState<Line>();
  const [label, setLabel] = useState<Label>();
  const [size, setSize] = useState<Size>();
  const [state, setState] = useState<"saving" | "failed">();
  const image = useRef<HTMLImageElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const stroke = useRef<{ points: Point[]; line: Line }>(undefined);
  const marks = history.at(-1)!;
  const saving = state === "saving";
  const placed = label?.text.trim() && size ? placeLabel(label, size) : undefined;
  const change = (next: Mark[]) => setHistory([...history, next]);
  const paint = (swatch: string) => ({
    color:
      swatch === themeColor
        ? getComputedStyle(sheet.current!).getPropertyValue("--button").trim()
        : swatch,
    outline: outlineOf(swatch),
  });

  function finishLabel() {
    setLabel(undefined);
    if (!placed) return marks;
    const next = [...marks, placed];
    change(next);
    return next;
  }
  function select(next: Tool) {
    finishLabel();
    setTool(next);
  }
  function undo() {
    if (label) setLabel(undefined);
    else if (history.length > 1) setHistory(history.slice(0, -1));
  }
  async function done() {
    if (saving || stroke.current) return;
    const next = finishLabel();
    if (!next.length) return close();
    setState("saving");
    try {
      await save(await flatten(image.current!, next, name));
      close();
    } catch {
      setState("failed");
    }
  }

  function pointAt({ currentTarget, clientX, clientY }: PointerEvent) {
    const { left, top, width } = currentTarget.getBoundingClientRect();
    const scale = size!.width / width;
    const at = (length: number) => Math.round(length * scale * 10) / 10;
    return { x: at(clientX - left), y: at(clientY - top), scale };
  }
  function press(e: PointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || saving || stroke.current || tool === "erase") return;
    const { scale, ...point } = pointAt(e);
    if (tool === "text") {
      // The press would take the focus from the field that opens.
      e.preventDefault();
      finishLabel();
      setLabel({ ...point, ...paint(color), text: "", size: labelSize * scale });
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const line = { path: "", color: paint(color).color, width: lineWidth * scale };
    stroke.current = { points: [point], line };
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    if (!stroke.current) return;
    const { points, line } = stroke.current;
    const { scale, ...point } = pointAt(e);
    if (tool === "draw") points.push(point);
    line.path = tool === "draw" ? strokePath(points) : arrowPath(points[0], point, line.width, size!);
    setLive({ ...line });
  }
  function release() {
    const line = stroke.current?.line;
    stroke.current = undefined;
    setLive(undefined);
    if (line?.path) change([...marks, line]);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    const key = e.key.toLowerCase();
    if (e.ctrlKey && !e.altKey && !e.shiftKey && key === "z") {
      e.preventDefault();
      if (!saving && !stroke.current) undo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (key === "enter" && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      void done();
    }
    const picked = tools.find((item) => item.key === key);
    if (picked && !saving && !stroke.current) select(picked.tool);
  }

  const half = label && size && label.y > size.height / 2;
  return (
    <div className="chat-viewer-keys" onKeyDown={onKeyDown}>
      <Viewer
        title={state === "failed" ? "The drawing could not be saved. Try again or cancel." : name}
        dismissable={false}
        closeLabel="Cancel drawing"
        zoom={false}
        close={() => !saving && close()}
        tools={
          <div className="chat-drawing-tools">
            <div className="row" role="group" aria-label="Drawing tool">
              {tools.map(({ tool: id, label, Icon }) => (
                <button
                  key={id}
                  data-tip
                  aria-label={label}
                  aria-pressed={tool === id}
                  onClick={() => select(id)}
                >
                  <Icon />
                </button>
              ))}
            </div>
            <div className="row" role="radiogroup" aria-label="Color">
              {colors.map(([swatch, name]) => (
                <input
                  key={swatch}
                  type="radio"
                  name="drawing-color"
                  data-tip
                  aria-label={name}
                  style={{ color: swatch }}
                  checked={color === swatch}
                  onChange={() => {
                    setColor(swatch);
                    if (tool === "erase") setTool("draw");
                    if (label) setLabel({ ...label, ...paint(swatch) });
                  }}
                />
              ))}
            </div>
            <button
              data-tip
              aria-label="Undo"
              disabled={saving || (!label && history.length === 1)}
              onClick={undo}
            >
              <Undo2 />
            </button>
            <button className="primary" disabled={saving || !size} onClick={() => void done()}>
              {saving ? "Saving…" : "Done"}
            </button>
          </div>
        }
      >
        <div className="chat-drawing">
          <div
            ref={sheet}
            tabIndex={-1}
            data-initial-focus
            style={
              size && {
                aspectRatio: `${size.width} / ${size.height}`,
                width: `min(100cqw, ${size.width}px, 100cqh * ${size.width / size.height})`,
              }
            }
          >
            {/* Without the attribute a canvas that holds the picture cannot be saved. */}
            <img
              ref={image}
              crossOrigin="anonymous"
              src={src}
              alt=""
              onLoad={({ currentTarget: { naturalWidth: width, naturalHeight: height } }) =>
                setSize({ width, height })
              }
            />
            {size && (
              <svg
                viewBox={`0 0 ${size.width} ${size.height}`}
                preserveAspectRatio="none"
                role="img"
                aria-label={"Draw on " + name}
                data-tool={tool}
                onPointerDown={press}
                onPointerMove={move}
                onPointerUp={release}
                onLostPointerCapture={release}
              >
                {marks.map((mark, i) => (
                  <g
                    key={i}
                    onPointerDown={(e) => {
                      if (tool !== "erase" || e.button !== 0 || saving) return;
                      change(marks.filter((other) => other !== mark));
                    }}
                  >
                    <Drawn mark={mark} />
                    {/* A thin line is hard to hit. */}
                    {tool === "erase" && "path" in mark && (
                      <path d={mark.path} stroke="transparent" strokeWidth={mark.width * 5} />
                    )}
                  </g>
                ))}
                {live && <Drawn mark={live} />}
                {placed && <Drawn mark={placed} />}
              </svg>
            )}
            {label && size && (
              <input
                key={label.x + " " + label.y}
                autoFocus
                aria-label="Text label"
                placeholder="Text label"
                value={label.text}
                style={{
                  left: `clamp(0px, ${(label.x / size.width) * 100}%, 100% - 192px)`,
                  top: `calc(${(label.y / size.height) * 100}% ${half ? "- 36px" : "+ 32px"})`,
                }}
                onChange={(e) => setLabel({ ...label, text: e.target.value })}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
                  e.preventDefault();
                  if (e.key === "Enter") finishLabel();
                  else setLabel(undefined);
                  sheet.current?.focus({ preventScroll: true });
                }}
              />
            )}
          </div>
        </div>
      </Viewer>
    </div>
  );
}
