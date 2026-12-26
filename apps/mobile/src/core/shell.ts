import { Terminal, type IBufferCell } from "@xterm/headless";
import { shellNames } from "@w-code/web/terminal/profiles";
import {
  terminalTaken,
  type TerminalRequest,
  type TerminalScreen,
  type TerminalSize,
  type TerminalState,
} from "@w-code/contracts/terminal";
import type { Thread } from "@w-code/contracts";
import type { Session, View } from "./session";

/*
 * One of the computer's shells on the phone. xterm keeps its screen, and the interface draws the
 * lines it shows. The shell belongs to the computer: a phone that leaves lets it run.
 */
export type ShellRef = Pick<TerminalState["sessions"][number], "id" | "thread" | "profile" | "cwd">;
export type Span = {
  text: string;
  color?: string;
  background?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
};
/** `isRunning` tells that the computer may still run it, so that the phone can return to it. */
export type Closed = { text: string; isRunning: boolean; isLost: boolean };
export type ShellView = {
  /** How many lines there are, the ones that scrolled away included. */
  length: number;
  /** Changes with every change of the screen. */
  version: number;
  isOpen: boolean;
  closed?: Closed;
};
export type ShellColors = { ansi: string[]; foreground: string; background: string };

const SCROLLBACK = 2000;
/** The computer takes no others. */
const MOST = { cols: 1000, rows: 500 };

/** The shells that run for a thread, and the ones it can start. */
export function shellsOf(info: View["info"], thread: string) {
  const { terminalShell = "", terminalShells = [] } = info?.preferences?.device ?? {};
  const names = shellNames(info?.terminalProfiles ?? [], { terminalShell, terminalShells });
  return {
    running: (info?.terminals?.sessions ?? []).filter((shell) => shell.thread === thread),
    /** The one the user prefers comes first. */
    names: names.toSorted((a, b) => Number(b === terminalShell) - Number(a === terminalShell)),
  };
}
export const newShell = ({ id }: Thread, profile: string, cwd: string): ShellRef => ({
  id: crypto.randomUUID(),
  thread: id,
  profile,
  cwd,
});

// Phone keyboards turn quotes and dashes into typographic ones, which no shell understands.
const plain = (text: string) =>
  text.replace(/[“”„]/g, '"').replace(/[‘’‚]/g, "'").replace(/—/g, "--").replace(/–/g, "-");
/**
 * What a phone's keyboard did to a text. It replaces whole words, so there are no single keys to
 * pass on.
 */
export function changeOf(before: string, after: string) {
  const [old, now] = [[...before], [...after]];
  let same = 0;
  while (same < old.length && old[same] === now[same]) same++;
  return { removed: old.length - same, added: now.slice(same).join("") };
}
/** What the shell has to hear when the keyboard turned `before` into `after`. */
export function typed(before: string, after: string) {
  const { removed, added } = changeOf(plain(before), plain(after));
  return "\x7f".repeat(removed) + added;
}
// What terminals send with Ctrl for keys that are no letters.
const otherControls = { keys: " 2345678/?", codes: "\0\0\x1b\x1c\x1d\x1e\x1f\x7f\x1f\x7f" };
/** What Ctrl makes of a key. One without a control code stays as it is. */
export function control(text: string) {
  const at = text.length === 1 ? otherControls.keys.indexOf(text) : -1;
  if (at >= 0) return otherControls.codes[at];
  return text.replace(/^[@-_a-z]/, (letter) => String.fromCharCode(letter.charCodeAt(0) & 31));
}

const cursorKeys = { Up: "A", Down: "B", Right: "C", Left: "D", End: "F", Home: "H" };
const otherKeys = { Esc: "\x1b", Tab: "\t", "Page up": "\x1b[5~", "Page down": "\x1b[6~" };
export type Key = keyof typeof cursorKeys | keyof typeof otherKeys;
function codeOf(key: Key, { isControl, isApplication }: { isControl: boolean; isApplication: boolean }) {
  if (!(key in cursorKeys)) return otherKeys[key as keyof typeof otherKeys];
  const letter = cursorKeys[key as keyof typeof cursorKeys];
  if (isControl) return "\x1b[1;5" + letter;
  return (isApplication ? "\x1bO" : "\x1b[") + letter;
}

const hex = (value: number) => "#" + value.toString(16).padStart(6, "0");
/** The colors after the first 16 are the same in every terminal. */
function paletteColor(index: number, ansi: string[]) {
  if (index < 16) return ansi[index];
  if (index >= 232) return hex((8 + (index - 232) * 10) * 0x010101);
  const level = (step: number) => (step ? 55 + step * 40 : 0);
  const at = index - 16;
  return hex((level(Math.floor(at / 36)) << 16) | (level(Math.floor(at / 6) % 6) << 8) | level(at % 6));
}
function lookOf(cell: IBufferCell, isCursor: boolean, colors: ShellColors): Omit<Span, "text"> {
  const { ansi } = colors;
  const bold = !!cell.isBold();
  let front = cell.isFgRGB() ? hex(cell.getFgColor()) : undefined;
  if (cell.isFgPalette()) {
    const index = cell.getFgColor();
    front = paletteColor(bold && index < 8 ? index + 8 : index, ansi);
  }
  let back = cell.isBgRGB() ? hex(cell.getBgColor()) : undefined;
  if (cell.isBgPalette()) back = paletteColor(cell.getBgColor(), ansi);
  // The cursor on inverted text turns it back.
  if (!!cell.isInverse() !== isCursor)
    [front, back] = [back ?? colors.background, front ?? colors.foreground];
  return {
    ...(front && { color: front }),
    ...(back && { background: back }),
    ...(bold && { bold }),
    ...(cell.isDim() && { dim: true }),
    ...(cell.isItalic() && { italic: true }),
    ...(cell.isUnderline() && { underline: true }),
    ...(cell.isStrikethrough() && { strike: true }),
  };
}

type Way = Pick<Session, "socket" | "get" | "noteShells">;
export function shellOf(session: Way, shell: ShellRef, colors: ShellColors, first: TerminalSize) {
  const { id, thread, profile, cwd } = shell;
  let size = fit(first);
  const term = new Terminal({
    ...size,
    scrollback: SCROLLBACK,
    allowProposedApi: true,
    // Windows draws long lines anew after a resize, so xterm must not wrap them as well.
    windowsPty: /^([a-z]:|\\\\)/i.test(cwd) ? { backend: "conpty" } : undefined,
  });
  let view: ShellView = { length: term.buffer.active.length, version: 0, isOpen: false };
  let socket: ReturnType<Way["socket"]> | undefined;
  let isCursorShown = true;
  /** The screen of a shell that ran already is drawn at its old size first. */
  let isDrawing = false;
  const watchers = new Set<() => void>();
  function show(change: Partial<ShellView> = {}) {
    view = { ...view, ...change, length: term.buffer.active.length, version: view.version + 1 };
    for (const watcher of [...watchers]) watcher();
  }
  const send = (request: TerminalRequest) => {
    if (view.isOpen) socket?.send(JSON.stringify(request));
  };
  const input = (data: string) => data && send({ type: "input", data });
  function takeSize() {
    if (isDrawing) return;
    term.resize(size.cols, size.rows);
    send({ type: "resize", ...size });
    show();
  }
  for (const [final, isShown] of [
    ["h", true],
    ["l", false],
  ] as const)
    term.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
      if (params.includes(25)) isCursorShown = isShown;
      return false;
    });
  // Programs ask the terminal for its state, and wait for the answer.
  term.onData(input);
  term.onWriteParsed(() => show());

  const isKnown = () => session.get().info?.terminals?.sessions.some((known) => known.id === id);
  const note = (isThere: boolean) =>
    session.noteShells((shells) => [
      ...shells.filter((known) => known.id !== id),
      ...(isThere ? [{ id, thread, profile, cwd, viewed: false }] : []),
    ]);

  function connect() {
    socket?.close();
    const isThere = isKnown();
    term.reset();
    isCursorShown = true;
    isDrawing = false;
    show({ isOpen: false, closed: undefined });
    socket = session.socket("/api/terminal", {
      open() {
        show({ isOpen: true });
        // The gateway signed this phone in, so the shell needs no token.
        send(
          isThere
            ? { type: "attach", token: "", id }
            : { type: "open", token: "", id, thread, profile, cwd, ...size },
        );
        note(true);
      },
      message(data) {
        if (typeof data !== "string") return term.write(data);
        const { screen, cols, rows }: TerminalScreen = JSON.parse(data);
        isDrawing = true;
        term.resize(cols, rows);
        term.write(screen, () => {
          isDrawing = false;
          takeSize();
        });
      },
      close(code, reason) {
        socket = undefined;
        const isLost = code === 1006;
        const isRunning = isLost || code === terminalTaken;
        if (!isRunning) note(false);
        show({
          isOpen: false,
          closed: {
            text:
              code === 1000
                ? "Process exited with code " + reason
                : reason || "The connection to the terminal was lost.",
            isRunning,
            isLost,
          },
        });
      },
    });
  }
  return {
    get: () => view,
    watch(watcher: () => void) {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    connect,
    /** Leaves the shell running. */
    leave() {
      socket?.close();
      socket = undefined;
    },
    input,
    press: (key: Key, isControl = false) =>
      input(codeOf(key, { isControl, isApplication: term.modes.applicationCursorKeysMode })),
    clear() {
      term.clear();
      send({ type: "clear" });
      show();
    },
    resize(to: TerminalSize) {
      const { cols, rows } = fit(to);
      if (cols === size.cols && rows === size.rows) return;
      size = { cols, rows };
      takeSize();
    },
    /** One line in parts that look the same, without the empty rest. */
    line(index: number): Span[] {
      const buffer = term.buffer.active;
      const line = buffer.getLine(index);
      const cursor =
        view.isOpen && isCursorShown && index === buffer.baseY + buffer.cursorY
          ? Math.min(buffer.cursorX, term.cols - 1)
          : -1;
      const spans: (Span & { key: string })[] = [];
      let filled = 0;
      const cell = buffer.getNullCell();
      for (let x = 0; line && x < line.length; x++) {
        // The second half of a wide character.
        if (!line.getCell(x, cell)?.getWidth()) continue;
        const text = cell.isInvisible() ? " " : cell.getChars() || " ";
        const look = lookOf(cell, x === cursor, colors);
        const key = JSON.stringify(look);
        const last = spans.at(-1);
        if (last?.key === key) last.text += text;
        else spans.push({ ...look, text, key });
        if (text !== " " || key !== "{}") filled = spans.length;
      }
      return spans.slice(0, filled).map(({ key: _, ...span }) => span);
    },
    text(lines: number) {
      const buffer = term.buffer.active;
      const texts = Array.from({ length: buffer.length }, (_, i) =>
        buffer.getLine(i)!.translateToString(true),
      );
      return texts.join("\n").trimEnd().split("\n").slice(-lines).join("\n");
    },
  };
}
export type OpenShell = ReturnType<typeof shellOf>;

const fit = ({ cols, rows }: TerminalSize): TerminalSize => ({
  cols: Math.min(MOST.cols, Math.max(2, Math.floor(cols))),
  rows: Math.min(MOST.rows, Math.max(1, Math.floor(rows))),
});
