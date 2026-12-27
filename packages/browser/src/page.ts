import { Deferred, Effect, Exit, Fiber, Scope, Semaphore } from "effect";
import { BrowserError, browserIO, type Chromium } from "./chromium";
import {
  webAddress,
  type Box,
  type FileRequest,
  type LogEntry,
  type MarkedBox,
  type MarkedElement,
  type MarkStep,
  type Markup,
  type PageDialog,
  type PageInput,
  type RecordingInput,
  type Scheme,
  type SelectMenu,
  type Size,
} from "./types";
import {
  describeElement,
  canShowKeys,
  menuAt,
  chooseOption,
  cursorAt,
  selectedText,
  sourceOf,
  watchTitle,
} from "./scripts";
import { findText } from "./find";
import { markedElement, markPage } from "./markup";
import { outline, type AxNode } from "./outline";

export type PageState = {
  url: string;
  title: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  error?: string;
  notice?: string;
  dialog?: PageDialog;
  files?: FileRequest;
};
export type PageEvents = {
  change: (patch: Partial<PageState>) => void;
  frame: (image: Buffer, ack: () => void) => void;
  log: (entry: LogEntry) => void;
  pointer: (x: number, y: number, press: boolean) => void;
  recording?: (kind: RecordingInput["kind"]) => ((input: RecordingInput) => void) | undefined;
  options: (menu: SelectMenu | null) => void;
  cursor: (cursor: string) => void;
};
export const defaultSize: Size = { width: 1280, height: 800 };
const failures: Record<string, string> = {
  ERR_CONNECTION_REFUSED: "Nothing is answering at this address. Is the server running?",
  ERR_NAME_NOT_RESOLVED: "This address could not be found.",
  ERR_INTERNET_DISCONNECTED: "This computer is offline.",
  ERR_CONNECTION_TIMED_OUT: "The site took too long to answer.",
};
const failure = (text: string) => {
  const code = text.replace(/^net::/, "");
  return failures[code] ?? (code.startsWith("ERR_CERT") ? "The site's certificate is not valid." : code);
};
/** A page can be stuck in its own script or a dialog, and nothing here may wait on it forever. */
export async function within<T>(
  work: Promise<T>,
  ms = 5000,
  late = "The page did not answer in time.",
  signal?: AbortSignal,
): Promise<T> {
  return Effect.runPromise(
    browserIO(() => work).pipe(
      Effect.timeoutOrElse({
        duration: ms,
        orElse: () => Effect.fail(new BrowserError({ message: late })),
      }),
    ),
    { signal },
  );
}
/** The size a JPEG says it has in its frame header. */
export function jpegSize(image: Buffer): Size | undefined {
  for (let at = 2; at + 9 < image.length; at += 2 + image.readUInt16BE(at + 2)) {
    const marker = image[at + 1];
    if (marker >= 0xc0 && marker <= 0xc2)
      return { width: image.readUInt16BE(at + 7), height: image.readUInt16BE(at + 5) };
  }
}
const clip = (text: unknown, limit: number) => String(text ?? "").slice(0, limit);
const keyCodes: Record<string, number> = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Backspace: 8,
  Delete: 46,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
  Space: 32,
};
export const pressable = Object.keys(keyCodes);

export type Page = ReturnType<typeof createPage>;
/** One live page. `target` is also the id of its main frame. */
export function createPage(chromium: Chromium, session: string, target: string, on: PageEvents) {
  // Bind cancellation to this caller. The panel and other threads share the process
  // but must never inherit an agent's abort signal.
  function commands(signal?: AbortSignal) {
    const send = (method: string, params: Record<string, unknown> = {}) => {
      if (!signal) return chromium.send(method, params, session);
      if (signal.aborted) return Promise.reject(signal.reason);
      return Effect.runPromise(
        browserIO(() => chromium.send(method, params, session, signal)),
        { signal },
      );
    };
    /** Scripts run in a world of their own: they see the document and none of the page's code. */
    async function world() {
      const made = await send("Page.createIsolatedWorld", { frameId: target, worldName: "w-code" });
      return made.executionContextId as number;
    }
    async function run<A extends unknown[], R>(script: (...args: A) => R, ...args: A): Promise<R> {
      const { result, exceptionDetails } = await within(
        send("Runtime.callFunctionOn", {
          functionDeclaration: script.toString(),
          executionContextId: await within(world()),
          arguments: args.map((value) => ({ value })),
          returnByValue: true,
        }),
      );
      if (exceptionDetails) throw Error("The page could not be read.");
      return result.value;
    }
    async function resolveNode(backendNodeId: number, executionContextId?: number) {
      const { object } = await within(send("DOM.resolveNode", { backendNodeId, executionContextId }));
      return object.objectId as string;
    }
    const callOn = async <R>(objectId: string, script: Function, ...args: object[]): Promise<R> => {
      const { result, exceptionDetails } = await within(
        send("Runtime.callFunctionOn", {
          objectId,
          functionDeclaration: script.toString(),
          arguments: args,
          returnByValue: true,
        }),
      );
      if (exceptionDetails) throw Error("The element could not be read.");
      return result.value;
    };
    async function history() {
      const { currentIndex, entries } = await send("Page.getNavigationHistory");
      // Every tab starts on a blank page that nobody asked for.
      const start = entries[0]?.url === "about:blank" ? 1 : 0;
      return {
        currentIndex: currentIndex - start,
        entries: entries.slice(start) as { id: number; url: string; title: string }[],
      };
    }

    function mouse(type: string, x: number, y: number, extra: Record<string, unknown> = {}) {
      // Places are in the page's pixels everywhere but here, where Chromium wants the view's.
      return send("Input.dispatchMouseEvent", { type, x: x * zoom, y: y * zoom, ...extra });
    }

    return { send, world, run, resolveNode, callOn, history, mouse };
  }
  const { send, world, run, resolveNode, callOn, history, mouse } = commands();
  const command = (method: string, params?: Record<string, unknown>) =>
    browserIO(() => send(method, params));
  const quiet = (method: string, params?: Record<string, unknown>) =>
    void send(method, params).catch(() => {});
  /** The room the page is shown in, and the pixels it lays itself out in, which are fewer zoomed in. */
  let room = defaultSize;
  let zoom = 1;
  let size = defaultSize;
  const { scale } = chromium;
  let casting = false;
  /** Until when, and for how many pictures, the page is kept drawing. */
  let drawUntil = 0;
  let captures = 0;
  const scope = Scope.makeUnsafe();
  let drawing = false;
  let disposed = false;
  let overlayAt = 0;
  let unanswered = 0;
  let behind = false;
  /**
   * Pictures and size changes take turns. Chromium changes the size for a picture and then puts
   * back the one before, so two at once leave a wrong one. The pointer of a zoomed page waits too.
   */
  const turns = Semaphore.makeUnsafe(1);
  /** Counts documents, so a reference read from one page never points into the next. */
  let documents = 0;
  // The address bar can already show a new request while the old document still emits titles.
  let committedUrl: string | undefined;
  let dialog: PageDialog | undefined;
  let dialogOpened: Deferred.Deferred<void> | undefined;
  /** The file field that waits for an answer. */
  let field: number | undefined;
  /** Frames inside the page, whose downloads are the page's. */
  const inner = new Set<string>();
  const inputs = Semaphore.makeUnsafe(1);
  let cursorTimer: Timer | undefined;
  let hover = { x: 0, y: 0 };
  let guarded = false;

  async function refreshHistory() {
    const { currentIndex, entries } = await history();
    const title = entries[currentIndex]?.title;
    on.change({
      back: currentIndex > 0,
      forward: currentIndex < entries.length - 1,
      ...(title ? { title: clip(title, 300) } : {}),
    });
  }
  // Page work is interrupted on disposal even if a CDP command never answers.
  const runPage = <A>(job: Effect.Effect<A, BrowserError>, signal?: AbortSignal) =>
    Effect.runPromise(
      Effect.forkIn(job, scope, { startImmediately: true }).pipe(
        Effect.flatMap((fiber) =>
          Fiber.join(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber))),
        ),
      ),
      { signal },
    );
  const metrics = Effect.gen(function* () {
    yield* command("Emulation.setDeviceMetricsOverride", {
      ...size,
      scale: zoom,
      deviceScaleFactor: scale * zoom,
      mobile: false,
      dontSetVisibleSize: true,
    });
    yield* command("Emulation.setVisibleSize", room);
  });
  const shape = Effect.fn("BrowserPage.shape")(function* (next: { room?: Size; zoom?: number }) {
    const nextRoom = next.room ?? room;
    const nextZoom = next.zoom ?? zoom;
    if (nextRoom.width === room.width && nextRoom.height === room.height && nextZoom === zoom) return;
    const previous = { room, zoom, size };
    room = nextRoom;
    zoom = nextZoom;
    size = { width: Math.round(room.width / zoom), height: Math.round(room.height / zoom) };
    yield* metrics.pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          ({ room, zoom, size } = previous);
        }),
      ),
    );
    if (casting) draw(200);
  }, turns.withPermit);
  function startCast() {
    quiet("Page.startScreencast", { format: "jpeg", quality: 85, everyNthFrame: 1 });
  }
  function frame(image: Buffer, ack: () => void) {
    // Right after a resize Chromium still sends the old surface, scaled. The next frame may be long.
    const drawn = jpegSize(image);
    // A zoomed page is laid out in whole pixels, each of which is several of a frame.
    const fits = (edge: number, wanted: number) =>
      Math.abs(edge - wanted * scale) <= 2 + (zoom === 1 ? 0 : zoom * scale);
    if (!casting || !drawn || !fits(drawn.width, room.width) || !fits(drawn.height, room.height))
      return ack();
    on.frame(image, ack);
  }
  /**
   * Chromium draws a page at rest once a second, which holds up its frames and pictures. A clear
   * overlay that keeps moving makes it draw right away, and the page cannot tell.
   */
  function draw(ms = 0) {
    drawUntil = Math.max(drawUntil, performance.now() + ms);
    if (drawing || disposed) return;
    drawing = true;
    const animate = Effect.gen(function* () {
      while (captures || performance.now() < drawUntil) {
        yield* browserIO(nudge);
        yield* Effect.sleep(16);
      }
      yield* browserIO(() => send("Overlay.hideHighlight"));
    });
    Effect.runSync(
      Effect.forkIn(
        animate.pipe(
          Effect.ignore,
          Effect.ensuring(
            Effect.sync(() => {
              drawing = false;
            }),
          ),
        ),
        scope,
        { startImmediately: true },
      ),
    );
  }
  function nudge() {
    overlayAt = 1 - overlayAt;
    const color = { r: 0, g: 0, b: 0, a: 0 };
    return send("Overlay.highlightRect", { x: overlayAt, y: 0, width: 1, height: 1, color });
  }
  /**
   * Chromium drops frames while earlier ones wait for their answer, also the last one of a change.
   * One more after that shows how the page ended up.
   */
  function answered() {
    if (--unanswered || !behind) return;
    behind = false;
    void nudge().catch(() => {});
  }
  const limited = <A>(effect: Effect.Effect<A, BrowserError>, duration = 5000) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration,
        orElse: () => Effect.fail(new BrowserError({ message: "The page did not answer in time." })),
      }),
    );
  const capture = Effect.fn("BrowserPage.capture")(function* (format: "jpeg" | "png", params: object) {
    captures++;
    draw();
    const result = yield* limited(
      command("Page.captureScreenshot", {
        format,
        ...(format === "jpeg" ? { quality: 80 } : {}),
        ...params,
      }),
      10_000,
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          captures--;
        }),
      ),
    );
    return `data:image/${format};base64,${result.data}`;
  });
  const picture = Effect.fn("BrowserPage.picture")(function* (format: "png" | "jpeg", area?: Box) {
    if (!casting) yield* limited(command("Page.bringToFront"));
    const shrink = Math.min(1, 1280 / (room.width * scale));
    if (!area && shrink === 1) return yield* capture(format, {});
    const { cssVisualViewport: view } = yield* limited(command("Page.getLayoutMetrics"));
    const { x, y, ...box } = area ?? { x: 0, y: 0, width: view.clientWidth, height: view.clientHeight };
    // A clipped picture changes what the page paints. Resume only a still-live stream.
    if (casting) yield* command("Page.stopScreencast");
    return yield* capture(format, {
      clip: { ...box, x: x + view.pageX, y: y + view.pageY, scale: area ? 1 : shrink },
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (casting && !disposed) startCast();
        }),
      ),
    );
  }, turns.withPermit);
  const screenshot = (format: "png" | "jpeg", area?: Box) => runPage(picture(format, area));
  const cast = Effect.fn("BrowserPage.cast")(function* (show: boolean) {
    if (casting) yield* command("Page.stopScreencast");
    casting = show;
    if (!show) return;
    yield* command("Page.bringToFront");
    if (disposed) return;
    startCast();
    draw(200);
  }, turns.withPermit);
  async function askForFiles(node: number | undefined, multiple: boolean) {
    const wants =
      node !== undefined &&
      (await callOn<{ accept: string; folder: boolean }>(
        await resolveNode(node, await world()),
        function (this: HTMLInputElement) {
          return { accept: this.accept, folder: this.webkitdirectory };
        },
      ));
    if (!wants || wants.folder)
      return on.change({
        notice: `The page asked for ${wants ? "a folder" : "a file"} in a way that does not work here.`,
      });
    field = node;
    on.change({ files: { multiple, accept: clip(wants.accept, 1000) }, notice: undefined });
  }
  async function describe({ id, changes }: MarkedBox, limit: number): Promise<MarkedElement> {
    const { result } = await within(
      send("Runtime.callFunctionOn", {
        functionDeclaration: markedElement.toString(),
        executionContextId: await within(world()),
        arguments: [{ value: id }],
      }),
    );
    if (!result.objectId) throw Error("A marked element is no longer on the page.");
    const found = await callOn<ReturnType<typeof describeElement>>(result.objectId, describeElement);
    // Frameworks keep their source hints in the page's own world, so the page can forge them.
    const hint = await within(send("DOM.describeNode", { objectId: result.objectId }))
      .then(({ node }) => resolveNode(node.backendNodeId))
      .then((object) => callOn<ReturnType<typeof sourceOf>>(object, sourceOf))
      .catch(() => undefined);
    return {
      selector: clip(found.selector, 500),
      tag: clip(found.tag, 60),
      text: clip(found.text, 500),
      html: clip(found.html, limit),
      box: found.box,
      components: Array.isArray(hint?.components)
        ? hint.components.slice(0, 6).map((name) => clip(name, 80))
        : [],
      source: hint?.source ? clip(hint.source, 300) : undefined,
      changes: changes.map((change) => clip(change, 300)),
    };
  }
  async function markup(areas: Box[]): Promise<Markup> {
    const { currentIndex, entries } = await history();
    const { marks } = (await run(markPage, { do: "look" })) ?? { marks: [] };
    const elements: MarkedElement[] = [];
    // One element may take more room in the message than each of many.
    for (const mark of marks) elements.push(await describe(mark, marks.length > 1 ? 500 : 2000));
    const boxes = [...elements.map(({ box }) => box), ...areas];
    const left = Math.max(0, Math.min(...boxes.map(({ x }) => x)) - 8);
    const top = Math.max(0, Math.min(...boxes.map(({ y }) => y)) - 8);
    const right = Math.max(...boxes.map(({ x, width }) => x + width)) + 8;
    const bottom = Math.max(...boxes.map(({ y, height }) => y + height)) + 8;
    const area = {
      x: left,
      y: top,
      width: Math.min(size.width, right) - left,
      height: Math.min(size.height, bottom) - top,
    };
    const image =
      area.width > 0 && area.height > 0
        ? await screenshot("png", area).catch(() => undefined)
        : undefined;
    return { url: clip(entries[currentIndex]?.url, 2000), view: size, elements, area, image };
  }

  function handle(method: string, params: any) {
    switch (method) {
      case "Page.screencastFrame": {
        if (++unanswered > 1) behind = true;
        const ack = () => {
          quiet("Page.screencastFrameAck", { sessionId: params.sessionId });
          answered();
        };
        frame(Buffer.from(params.data, "base64"), ack);
        break;
      }
      case "Page.frameStartedLoading":
        if (params.frameId === target) on.change({ loading: true, notice: undefined });
        break;
      case "Page.frameStoppedLoading":
        if (params.frameId !== target) break;
        on.change({ loading: false });
        // Earlier than this the history can still point at the page before.
        void refreshHistory().catch(() => {});
        break;
      case "Page.frameNavigated": {
        const { frame } = params;
        if (frame.parentId) break;
        documents++;
        on.options(null);
        if (field !== undefined) on.change({ files: (field = undefined) });
        committedUrl = frame.unreachableUrl ? undefined : frame.url + (frame.urlFragment ?? "");
        if (frame.unreachableUrl) on.change({ url: frame.unreachableUrl, title: "" });
        else if (frame.url !== "about:blank")
          on.change({ url: committedUrl, title: "", error: undefined });
        break;
      }
      case "Runtime.bindingCalled":
        if (params.name === "wcodeTitle") on.change({ title: clip(params.payload, 300) });
        break;
      case "Page.navigatedWithinDocument":
        if (params.frameId !== target) break;
        if (committedUrl) committedUrl = params.url;
        on.change({ url: params.url });
        void refreshHistory().catch(() => {});
        break;
      case "Page.javascriptDialogOpening":
        dialog = {
          type: params.type,
          message: clip(params.message, 2000),
          value: clip(params.defaultPrompt, 2000),
        };
        on.change({ dialog });
        if (dialogOpened) Deferred.doneUnsafe(dialogOpened, Effect.void);
        break;
      case "Page.javascriptDialogClosed":
        dialog = undefined;
        on.change({ dialog });
        break;
      case "Page.fileChooserOpened":
        void askForFiles(params.backendNodeId, params.mode === "selectMultiple").catch(() => {});
        break;
      case "Page.frameAttached":
        inner.add(params.frameId);
        break;
      case "Page.frameDetached":
        // A frame that only moved to another process keeps its id.
        if (params.reason !== "swap") inner.delete(params.frameId);
        break;
      case "Inspector.targetCrashed":
        on.change({ error: "This page crashed. Reload it to try again.", loading: false });
        break;
      case "Runtime.consoleAPICalled": {
        const level = { error: "error", assert: "error", warning: "warning", info: "info" }[
          params.type as string
        ] as LogEntry["level"] | undefined;
        const at = params.stackTrace?.callFrames?.[0];
        on.log({
          level: level ?? "log",
          text: clip(
            params.args
              .map((arg: any) =>
                arg.type === "string" ? arg.value : (arg.description ?? JSON.stringify(arg.value)),
              )
              .join(" "),
            4000,
          ),
          source: at?.url ? clip(`${at.url}:${at.lineNumber + 1}`, 500) : undefined,
          time: Date.now(),
        });
        break;
      }
      case "Runtime.exceptionThrown": {
        const { exception, text, url, lineNumber } = params.exceptionDetails;
        on.log({
          level: "error",
          text: clip(exception?.description ?? `${text} ${exception?.value ?? ""}`, 4000),
          source: url ? clip(`${url}:${lineNumber + 1}`, 500) : undefined,
          time: Date.now(),
        });
        break;
      }
      case "Log.entryAdded": {
        const { level, text, url } = params.entry;
        on.log({
          level: level === "verbose" ? "log" : level,
          text: clip(text, 4000),
          source: url ? clip(url, 500) : undefined,
          time: Date.now(),
        });
        break;
      }
    }
  }

  // The popup of a select is drawn outside the page, where no frame shows it. The workbench
  // draws the list instead and the press never reaches the page.
  async function guardSelect(x: number, y: number) {
    const menu = await run(menuAt, x, y).catch(() => null);
    guarded = !!menu;
    if (menu) on.options(menu);
    return guarded;
  }
  async function showKey(key: string, modifiers: number, held: boolean) {
    const show = on.recording?.("key");
    if (!show || dialog) return;
    if (held && !(await run(canShowKeys).catch(() => false))) return;
    const label = [
      modifiers & 2 && "Ctrl",
      modifiers & 1 && "Alt",
      modifiers & 8 && "Shift",
      modifiers & 4 && "⌘",
      !["Control", "Alt", "Shift", "Meta"].includes(key) && (key === " " ? "Space" : key),
    ]
      .filter(Boolean)
      .join(" + ");
    show({ kind: "key", ...size, label: held ? label : "", held });
  }
  async function input(event: PageInput) {
    if (zoom !== 1) await Effect.runPromise(turns.withPermit(Effect.void));
    switch (event.type) {
      case "mouse": {
        const { x, y, modifiers, button, buttons, clicks } = event;
        if (buttons || event.action !== "move")
          on.recording?.("pointer")?.({ kind: "pointer", ...size, x, y, held: !!buttons });
        if (event.action === "down" && button === "left" && !dialog) {
          if (await guardSelect(x, y)) return;
        }
        if (event.action === "up" && guarded) return void (guarded = false);
        const type = { move: "mouseMoved", down: "mousePressed", up: "mouseReleased" }[event.action];
        void mouse(type, x, y, { modifiers, button, buttons, clickCount: clicks }).catch(() => {});
        hover = { x, y };
        if (event.action === "move" && !cursorTimer && !dialog)
          cursorTimer = setTimeout(() => {
            cursorTimer = undefined;
            run(cursorAt, hover.x, hover.y).then(on.cursor, () => {});
          }, 80);
        return;
      }
      case "wheel":
        void mouse("mouseWheel", event.x, event.y, {
          modifiers: event.modifiers,
          deltaX: event.dx,
          deltaY: event.dy,
        }).catch(() => {});
        return;
      case "key": {
        if (!event.repeat) await showKey(event.key, event.modifiers, event.action === "down");
        const printable = event.key.length === 1 && !(event.modifiers & 7);
        const text = event.key === "Enter" ? "\r" : printable ? event.key : undefined;
        quiet("Input.dispatchKeyEvent", {
          type: event.action === "up" ? "keyUp" : text ? "keyDown" : "rawKeyDown",
          key: event.key,
          code: event.code,
          windowsVirtualKeyCode: event.keyCode,
          modifiers: event.modifiers,
          autoRepeat: event.repeat,
          ...(event.action === "down" && text ? { text } : {}),
        });
        return;
      }
      case "text":
        return quiet("Input.insertText", { text: event.text });
      case "compose": {
        const { text } = event;
        const end = text.length;
        return quiet("Input.imeSetComposition", { text, selectionStart: end, selectionEnd: end });
      }
      case "option":
        on.options(null);
        if (event.index !== null) await run(chooseOption, event.index).catch(() => {});
    }
  }

  const reference = (id: number) => `p${documents}e${id}`;
  function nodeOf(ref: string) {
    const match = /^p(\d+)e(\d+)$/.exec(ref);
    if (!match) throw Error("Unknown element reference. Read the page and use one it lists.");
    if (Number(match[1]) !== documents)
      throw Error("The page changed since it was read. Read it again for new references.");
    return Number(match[2]);
  }
  function requireNoDialog() {
    if (dialog)
      throw Error(
        `The page shows a ${dialog.type} dialog: ${JSON.stringify(dialog.message)}. Answer it first.`,
      );
  }
  const navigate = Effect.fn("BrowserPage.navigate")(function* (url: string, signal?: AbortSignal) {
    if (signal?.aborted) return yield* new BrowserError({ message: "The browser action was stopped." });
    const navigationCommands = commands(signal);
    const address = webAddress(url);
    if (!address)
      return yield* new BrowserError({
        message: "Only http and https pages open in the built-in browser.",
      });
    on.change({ url: address, error: undefined, notice: undefined, loading: true });
    const asks = (dialogOpened = yield* Deferred.make<void>());
    // A before-unload prompt releases the caller. The navigation still needs to update
    // history if the user decides to stay, so it belongs to the page's scope.
    const navigateTo = Effect.gen(function* () {
      const { errorText, isDownload } = yield* browserIO(() =>
        navigationCommands.send("Page.navigate", { url: address }),
      );
      const aborted = errorText === "net::ERR_ABORTED";
      if (isDownload || (Deferred.isDoneUnsafe(asks) && aborted)) {
        const { currentIndex, entries } = yield* browserIO(navigationCommands.history);
        on.change({ url: entries[currentIndex]?.url ?? "", loading: false });
        return;
      }
      if (errorText && !aborted) on.change({ error: failure(errorText), loading: false });
      return errorText ? failure(errorText) : undefined;
    });
    const navigation = yield* Effect.forkIn(navigateTo, scope, { startImmediately: true });
    return yield* limited(Effect.raceFirst(Fiber.join(navigation), Deferred.await(asks)), 30_000).pipe(
      Effect.onInterrupt(() => Fiber.interrupt(navigation)),
      Effect.ensuring(
        Effect.sync(() => {
          if (dialogOpened === asks) dialogOpened = undefined;
        }),
      ),
    );
  });
  const setupEffect = Effect.fn("BrowserPage.setup")(function* (userAgent: string) {
    yield* Effect.all(
      [
        command("Page.enable"),
        command("Runtime.enable"),
        command("Log.enable"),
        command("DOM.enable").pipe(Effect.andThen(command("Overlay.enable"))),
        command("Emulation.setUserAgentOverride", { userAgent }),
        command("Emulation.setFocusEmulationEnabled", { enabled: true }),
        command("Page.setInterceptFileChooserDialog", { enabled: true }),
        command("Runtime.addBinding", { name: "wcodeTitle", executionContextName: "w-code-title" }),
        command("Page.addScriptToEvaluateOnNewDocument", {
          source: `(${watchTitle})()`,
          worldName: "w-code-title",
        }),
        metrics,
      ],
      { concurrency: "unbounded", discard: true },
    );
  });
  function actions(signal?: AbortSignal) {
    const { send, world, run, resolveNode, callOn, history, mouse } = commands(signal);
    async function pointOf(ref: string) {
      const backendNodeId = nodeOf(ref);
      try {
        await within(send("DOM.scrollIntoViewIfNeeded", { backendNodeId }));
        const { quads } = await within(send("DOM.getContentQuads", { backendNodeId }));
        const quad = (quads as number[][]).find(
          (q) => Math.abs(q[2] - q[0]) >= 1 && Math.abs(q[5] - q[1]) >= 1,
        );
        if (!quad) throw Error();
        const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
        const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
        return { backendNodeId, x, y };
      } catch {
        throw Error("That element is no longer visible on the page. Read the page again.");
      }
    }
    async function pressAt(x: number, y: number) {
      if (zoom !== 1) await Effect.runPromise(turns.withPermit(Effect.void), { signal });
      signal?.throwIfAborted();
      on.pointer(x, y, false);
      await within(mouse("mouseMoved", x, y));
      signal?.throwIfAborted();
      on.pointer(x, y, true);
      on.recording?.("pointer")?.({ kind: "pointer", ...size, x, y, held: false });
      const press = { button: "left", buttons: 1, clickCount: 1 };
      // A click that opens a dialog is only answered once the dialog is closed.
      const settled = Promise.all([
        mouse("mousePressed", x, y, press),
        mouse("mouseReleased", x, y, press),
      ]);
      settled.catch(() => {});
      for (const end = Date.now() + 5000; !dialog && Date.now() < end;)
        if (await Promise.race([settled.then(() => true), Bun.sleep(50).then(() => false)])) break;
    }

    return {
      /** What an element is called, to say what an agent wants to do with it. */
      async nameOf(ref: string) {
        const node = await resolveNode(nodeOf(ref), await world()).catch(() => undefined);
        if (!node) throw Error("That element is no longer on the page. Read the page again.");
        return callOn<string>(node, function (this: Element) {
          const field = this as HTMLInputElement;
          const label = field.labels?.[0]?.innerText || this.getAttribute("aria-label");
          return (label || (this as HTMLElement).innerText || field.placeholder || this.localName)
            .trim()
            .slice(0, 80);
        });
      },

      async go(delta: -1 | 1) {
        const { currentIndex, entries } = await history();
        const entry = entries[currentIndex + delta];
        if (entry) await send("Page.navigateToHistoryEntry", { entryId: entry.id });
      },

      answer: (accept: boolean, promptText?: string) =>
        send("Page.handleJavaScriptDialog", { accept, promptText }),

      // What an agent does. Each call ends or fails in bounded time.
      screenshot: () => {
        requireNoDialog();
        signal?.throwIfAborted();
        return runPage(picture("jpeg"), signal);
      },
      async read() {
        requireNoDialog();
        const { nodes } = await within(send("Accessibility.getFullAXTree"));
        return outline(nodes as AxNode[], reference);
      },
      async click(at: { ref: string } | { x: number; y: number }) {
        requireNoDialog();
        if (!("ref" in at)) {
          if (at.x < 0 || at.y < 0 || at.x >= size.width || at.y >= size.height)
            throw Error(`The page is ${size.width} × ${size.height}.`);
          return pressAt(at.x, at.y);
        }
        const { backendNodeId, x, y } = await pointOf(at.ref);
        const hit = await within(
          send("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y) }),
        ).catch(() => undefined);
        if (hit && hit.backendNodeId !== backendNodeId) {
          const context = await world();
          const cover = await callOn<string | null>(
            await resolveNode(backendNodeId, context),
            function (this: Element, other: Node) {
              if (this.contains(other) || other.contains(this) || other.getRootNode() !== document)
                return null;
              const top = other instanceof Element ? other : other.parentElement;
              if (!top || this.contains(top)) return null;
              return top.tagName.toLowerCase() + (top.id ? "#" + top.id : "");
            },
            { objectId: await resolveNode(hit.backendNodeId, context) },
          );
          if (cover)
            throw Error(`That element is covered by ${clip(cover, 80)}, so a click would not reach it.`);
        }
        await pressAt(x, y);
      },
      async type(ref: string, text: string, clear: boolean, submit: boolean) {
        requireNoDialog();
        const { backendNodeId, x, y } = await pointOf(ref);
        signal?.throwIfAborted();
        on.pointer(x, y, false);
        const node = await resolveNode(backendNodeId, await world());
        const kind = await callOn<string>(
          node,
          function (this: Element, wanted: string) {
            if (this instanceof HTMLSelectElement) {
              const index = [...this.options].findIndex((o) => o.label === wanted || o.value === wanted);
              if (index < 0) return "no-option";
              this.selectedIndex = index;
              this.dispatchEvent(new Event("input", { bubbles: true }));
              this.dispatchEvent(new Event("change", { bubbles: true }));
              return "select";
            }
            return (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) &&
              (this.disabled || this.readOnly)
              ? "locked"
              : "text";
          },
          { value: text },
        );
        if (kind === "no-option") throw Error("The list has no option with that label or value.");
        if (kind === "locked") throw Error("That field cannot be edited.");
        if (kind === "select") return;
        await within(send("DOM.focus", { backendNodeId })).catch(() => pressAt(x, y));
        if (clear) {
          await callOn(node, function (this: Element) {
            if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) this.select();
            else getSelection()?.selectAllChildren(this);
          });
          if (!text) await this.press("Delete");
        }
        if (text) await within(send("Input.insertText", { text }));
        if (submit) await this.press("Enter");
      },
      async press(key: string, modifiers = 0) {
        requireNoDialog();
        await showKey(key, modifiers, true);
        await showKey(key, modifiers, false);
        const keyCode = keyCodes[key] ?? (/^[a-z\d]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0);
        const value = key === "Space" ? " " : key;
        const event = { key: value, code: "", windowsVirtualKeyCode: keyCode, modifiers };
        const text = key === "Enter" ? "\r" : value.length === 1 && !(modifiers & 7) ? value : undefined;
        signal?.throwIfAborted();
        const down = send("Input.dispatchKeyEvent", {
          type: text ? "keyDown" : "rawKeyDown",
          ...event,
          ...(text ? { text } : {}),
        });
        try {
          await within(Promise.race([down, Bun.sleep(1000)]));
        } finally {
          // Release a key already sent even when the action was interrupted.
          quiet("Input.dispatchKeyEvent", { type: "keyUp", ...event });
        }
      },
      async scroll(dx: number, dy: number) {
        requireNoDialog();
        signal?.throwIfAborted();
        const x = size.width / 2;
        const y = size.height / 2;
        on.pointer(x, y, false);
        await within(mouse("mouseWheel", x, y, { deltaX: dx, deltaY: dy }));
      },
      /** The text a person can read, for a wait on it. */
      text: () => run(() => document.body?.innerText ?? ""),
    };
  }
  return {
    ...actions(),
    forAgent: (signal: AbortSignal) => ({
      ...actions(signal),
      get size() {
        return size;
      },
    }),
    handle,
    holds: (frame: string) => inner.has(frame),
    setupEffect,
    setup: (userAgent: string) => runPage(setupEffect(userAgent)),
    shape,
    castEffect: cast,
    dispose() {
      disposed = true;
      casting = false;
      clearTimeout(cursorTimer);
      Effect.runFork(Scope.close(scope, Exit.void));
    },
    get size() {
      return size;
    },
    get casting() {
      return casting;
    },
    get committedUrl() {
      return committedUrl;
    },
    /** How a panel draws the page: its layout, the zoom, and the pixels of a frame for one of it. */
    get drawn() {
      return { ...size, zoom, scale: scale * zoom };
    },
    resize: (next: Size, signal?: AbortSignal) => runPage(shape({ room: next }), signal),
    zoom: (next: number) => runPage(shape({ zoom: next })),
    find: (query: string, step: -1 | 0 | 1) => run(findText, query, step),
    scheme: (scheme: Scheme, signal?: AbortSignal) =>
      commands(signal).send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: scheme === "system" ? "" : scheme }],
      }),
    navigateEffect: navigate,
    navigate: (url: string) => runPage(navigate(url)),
    reload: (ignoreCache = false) => send("Page.reload", { ignoreCache }),
    stop: () => send("Page.stopLoading"),
    /** Starts over for a new viewer, since the first frame is only sent on a start. */
    cast: (show: boolean) => runPage(cast(show)),
    input(event: PageInput) {
      Effect.runSync(
        Effect.forkIn(browserIO(() => input(event)).pipe(inputs.withPermit, Effect.ignore), scope, {
          startImmediately: true,
        }),
      );
    },
    /** What the panel shows, in full size. */
    picture: () => screenshot("png", { x: 0, y: 0, ...size }),
    mark: (step: MarkStep) => run(markPage, step),
    markup,
    copy: () => run(selectedText),
    async files(paths: string[]) {
      const backendNodeId = field;
      if (backendNodeId === undefined) throw Error("The page no longer asks for a file.");
      on.change({ files: (field = undefined) });
      if (paths.length) await send("DOM.setFileInputFiles", { files: paths, backendNodeId });
    },
  };
}
