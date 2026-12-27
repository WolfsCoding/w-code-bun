import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { BrowserTab, PageInput, SelectMenu, Size } from "@w-code/browser/types";
import type { Attachment } from "@w-code/contracts";
import { ActionMenu } from "../ui/popover";
import { browser } from "./client";
import { usePreferences } from "../settings/context";
import { Markup } from "./Markup";
import { record } from "./recording";

const held = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
  (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
const buttons = ["left", "middle", "right"] as const;
/** The room of the last panel. A floating page is laid out for it, so it does not change. */
let lastRoom: Size = { width: 1280, height: 800 };
export const pageRoom = () => lastRoom;

/** The picture of a page that runs in the host, and the pointer and keys sent back to it. */
export function Surface({
  tab,
  agent: acting,
  focusRequest,
  recording,
  recorded,
  markup,
  floating = false,
}: {
  tab: BrowserTab;
  /** An agent uses the browser, so its pointer shows. */
  agent: boolean;
  focusRequest: number;
  recording: boolean;
  /** A recording ends with its page: when it is stopped, and when another tab is shown. */
  recorded: () => void;
  /** The page is being marked up, and this takes what comes of it. */
  markup?: { attach: (attachment: Attachment) => void; close: () => void };
  /** Draws the page as large as it fits and leaves its size alone. */
  floating?: boolean;
}) {
  const { id } = tab;
  const space = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const move = useRef<PageInput>(null);
  const cut = useRef<PageInput>(null);
  const painted = useRef<() => void>(null);
  const press = useRef({ at: 0, x: 0, y: 0, count: 0 });
  const [room, measure] = useState<Size>();
  const turned = useRef(0);
  const [page, setPage] = useState<Size & { scale: number; zoom: number }>();
  const [frame, setFrame] = useState<Size>();
  const [cursor, setCursor] = useState("default");
  const [menu, setMenu] = useState<SelectMenu | null>(null);
  const [agent, setAgent] = useState<{ x: number; y: number; press: number }>();
  const send = (input: PageInput) => browser.send({ type: "input", tab: id, input });
  /** Pixels of the window for one of the page. */
  const fit = room && page ? Math.min(page.zoom, room.width / page.width, room.height / page.height) : 1;

  useEffect(() => {
    const node = space.current!;
    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = node;
      if (width && height) measure({ width, height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!room) return;
    if (!floating) lastRoom = room;
    browser.send({ type: "view", tab: id, ...lastRoom });
  }, [id, floating ? !!room : room]);
  useEffect(() => () => browser.send({ type: "view", tab: null, width: 0, height: 0 }), [id]);
  useEffect(() => {
    let last = Promise.resolve();
    return browser.draw((image) => {
      last = last.then(async () => {
        const bitmap = await createImageBitmap(new Blob([image])).catch(() => null);
        const target = canvas.current;
        if (bitmap && target) {
          if (target.width !== bitmap.width || target.height !== bitmap.height) {
            const { width, height } = bitmap;
            Object.assign(target, { width, height });
            setFrame({ width, height });
          }
          target.getContext("2d")!.drawImage(bitmap, 0, 0);
          painted.current?.();
        }
        bitmap?.close();
        browser.send({ type: "ack" });
      });
    });
  }, []);
  useEffect(() => {
    return browser.listen((event) => {
      if (event.type === "viewing" && event.tab === id) setPage(event);
      if (event.type === "cursor") setCursor(event.cursor);
      if (event.type === "options" && event.tab === id) setMenu(event.menu);
      if (event.type === "pointer" && event.tab === id)
        setAgent((old) => ({
          x: event.x,
          y: event.y,
          press: (old?.press ?? 0) + (event.press ? 1 : 0),
        }));
      if (event.type === "clipboard") {
        if (event.text) void navigator.clipboard.writeText(event.text).catch(() => {});
        if (cut.current) browser.send({ type: "input", tab: id, input: cut.current });
        cut.current = null;
      }
    });
  }, [id]);
  const drawing = !!frame;
  const preferences = usePreferences();
  const ended = useEffectEvent(recorded);
  useEffect(() => {
    if (!recording || !drawing) return;
    const stop = record(canvas.current!, id, preferences);
    return () => {
      stop();
      ended();
    };
  }, [recording, drawing, id]);
  useEffect(() => {
    if (focusRequest) keys.current?.focus({ preventScroll: true });
  }, [focusRequest]);

  function point(e: { clientX: number; clientY: number }) {
    const box = canvas.current!.getBoundingClientRect();
    return { x: (e.clientX - box.left) / fit, y: (e.clientY - box.top) / fit };
  }
  function pointer(e: PointerEvent<HTMLCanvasElement>, action: "move" | "down" | "up") {
    if (e.button > 2) return;
    // Pointer events carry no click count, and the page needs it for a double click.
    const last = press.current;
    if (action === "down") {
      const near = Math.abs(last.x - e.clientX) < 5 && Math.abs(last.y - e.clientY) < 5;
      const count = near && e.timeStamp - last.at < 500 ? last.count + 1 : 1;
      press.current = { at: e.timeStamp, x: e.clientX, y: e.clientY, count };
    }
    const input: PageInput = {
      type: "mouse",
      action,
      ...point(e),
      button: action === "move" ? (e.buttons & 1 ? "left" : "none") : buttons[e.button],
      buttons: e.buttons,
      clicks: action === "move" ? 0 : press.current.count,
      modifiers: held(e),
    };
    if (action === "move") {
      // One position a frame is all the page can show.
      if (!move.current) requestAnimationFrame(flush);
      move.current = input;
      return;
    }
    flush();
    send(input);
  }
  function flush() {
    if (move.current) send(move.current);
    move.current = null;
  }
  const wheel = useEffectEvent((e: WheelEvent) => {
    if (!(e.target as Element).closest(".wb-page, .wb-marks")) return;
    e.preventDefault();
    const lines = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (room?.height ?? 800) : 1;
    if (e.ctrlKey || e.metaKey) {
      // One notch of a wheel is about 100. A touchpad sends many small ones for the same way.
      turned.current += e.deltaY * lines;
      if (Math.abs(turned.current) < 50) return;
      browser.send({ type: "zoom", tab: id, step: turned.current < 0 ? 1 : -1 });
      turned.current = 0;
      return;
    }
    const unit = lines / (page?.zoom ?? 1);
    send({ type: "wheel", ...point(e), modifiers: held(e), dx: e.deltaX * unit, dy: e.deltaY * unit });
  });
  useEffect(() => {
    const node = space.current!;
    const listener = (e: WheelEvent) => wheel(e);
    node.addEventListener("wheel", listener, { passive: false });
    return () => node.removeEventListener("wheel", listener);
  }, []);

  function key(e: KeyboardEvent<HTMLTextAreaElement>, action: "down" | "up") {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    // The field below keeps dead keys, input methods and pasted text, and sends what they make.
    if (e.key === "Process" || e.key === "Dead" || e.key === "Unidentified") return;
    const shortcut = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (shortcut && e.key.toLowerCase() === "v") return;
    const altGraph = e.getModifierState("AltGraph");
    const input: PageInput = {
      type: "key",
      action,
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
      modifiers: altGraph && e.key.length === 1 ? 0 : held(e),
      repeat: e.repeat,
    };
    e.preventDefault();
    if (action === "down" && shortcut && /^[cx]$/i.test(e.key)) {
      if (e.key.toLowerCase() === "x") cut.current = input;
      browser.send({ type: "copy", tab: id });
      return;
    }
    send(input);
  }
  function typed() {
    const field = keys.current!;
    if (field.value) send({ type: "text", text: field.value });
    field.value = "";
  }

  const size = page && { width: page.width * fit, height: page.height * fit };
  // A frame keeps its own size, since the next one can be of a page that was resized.
  const drawn = page && frame ? fit / page.scale : 0;
  return (
    <div className="wb-space fill" ref={space}>
      <div className="wb-page" data-fixed={tab.viewport && ""} style={size}>
        <canvas
          ref={canvas}
          style={{
            width: (frame?.width ?? 0) * drawn,
            height: (frame?.height ?? 0) * drawn,
            cursor,
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            // An input method opens its list at the field, which should be near what one types into.
            const { offsetX, offsetY } = e.nativeEvent;
            Object.assign(keys.current!.style, { left: offsetX + "px", top: offsetY + 12 + "px" });
            keys.current!.focus({ preventScroll: true });
            pointer(e, "down");
          }}
          onPointerMove={(e) => pointer(e, "move")}
          onPointerUp={(e) => pointer(e, "up")}
          onContextMenu={(e) => e.preventDefault()}
        />
        <textarea
          ref={keys}
          className="wb-keys"
          aria-label={`Page: ${tab.title || tab.url}`}
          autoComplete="off"
          spellCheck={false}
          onKeyDown={(e) => key(e, "down")}
          onKeyUp={(e) => key(e, "up")}
          onInput={(e) => {
            if (!(e.nativeEvent as InputEvent).isComposing) typed();
          }}
          onCompositionUpdate={(e) => send({ type: "compose", text: e.data })}
          onCompositionEnd={(e) => {
            if (!e.data) send({ type: "compose", text: "" });
            typed();
          }}
        />
        {acting && agent && (
          <span
            key={agent.press}
            className="wb-agent-pointer"
            data-press={agent.press > 0 && ""}
            style={{ left: agent.x * fit, top: agent.y * fit }}
          />
        )}
        {menu && canvas.current && (
          <Choices
            menu={menu}
            at={{
              x: canvas.current.getBoundingClientRect().left + menu.x * fit,
              y: canvas.current.getBoundingClientRect().top + (menu.y + menu.height) * fit,
            }}
            pick={(index) => {
              setMenu(null);
              send({ type: "option", index });
              keys.current?.focus({ preventScroll: true });
            }}
          />
        )}
      </div>
      {markup && room && page && <Markup {...{ tab, room, page, fit, painted }} {...markup} />}
    </div>
  );
}

function Choices(props: {
  menu: SelectMenu;
  at: { x: number; y: number };
  pick: (index: number | null) => void;
}) {
  const { menu, pick } = props;
  // A new object each time would place the list again and take the focus back.
  const [anchor] = useState(props.at);
  return (
    <ActionMenu
      label="Options"
      className="wb-options"
      anchor={anchor}
      align="start"
      onClose={() => pick(null)}
      items={menu.options.map(({ label, disabled }, index) => ({
        label,
        disabled,
        checked: index === menu.value,
        action: () => pick(index),
      }))}
    />
  );
}
