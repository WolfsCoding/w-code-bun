/** How a terminal would show a stretch of text. A color is a CSS color. */
export type AnsiStyle = {
  color?: string;
  background?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  inverse?: boolean;
};
export type AnsiRun = { text: string; style?: AnsiStyle };

const levels = [0, 95, 135, 175, 215, 255];
/** One of the 256 numbered colors. The theme decides the first sixteen. */
function numbered(n: number) {
  if (!(n >= 0 && n < 256)) return;
  if (n < 16) return `var(--ansi-${n})`;
  if (n >= 232) return `rgb(${Array(3).fill(8 + (n - 232) * 10)})`;
  const cube = n - 16;
  return `rgb(${[levels[Math.floor(cube / 36)], levels[Math.floor(cube / 6) % 6], levels[cube % 6]]})`;
}

const flags: Record<number, AnsiStyle> = {
  1: { bold: true },
  2: { dim: true },
  3: { italic: true },
  4: { underline: true },
  7: { inverse: true },
  9: { strike: true },
  22: { bold: undefined, dim: undefined },
  23: { italic: undefined },
  24: { underline: undefined },
  27: { inverse: undefined },
  29: { strike: undefined },
  39: { color: undefined },
  49: { background: undefined },
};
function restyle(style: AnsiStyle | undefined, parameters: string): AnsiStyle | undefined {
  // Some programs write the parts of one color with colons.
  const codes = parameters.split(/[;:]/).map(Number);
  let next: AnsiStyle = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    const part = Math.floor(code / 10);
    if (code === 0) next = {};
    else if (code === 38 || code === 48) {
      const short = codes[i + 1] === 5;
      const color = short ? numbered(codes[i + 2]) : `rgb(${codes.slice(i + 2, i + 5)})`;
      next[code === 38 ? "color" : "background"] = color;
      i += short ? 2 : 4;
    } else if (flags[code]) Object.assign(next, flags[code]);
    else if ((part === 3 || part === 9) && code % 10 < 8)
      next.color = numbered((code % 10) + (part === 9 ? 8 : 0));
    else if ((part === 4 || part === 10) && code % 10 < 8)
      next.background = numbered((code % 10) + (part === 10 ? 8 : 0));
  }
  return Object.values(next).some(Boolean) ? next : undefined;
}

// A control sequence, one that has not fully arrived yet, a string such as a window title, any
// other escape, a character that moves the cursor, one that shows nothing, and text.
const tokens =
  /\x1b\[([\d;:?<=>]*)[ -/]*([@-~])|\x1b\[[\d;:?<=>]*[ -/]*$|\x1b[\]P^_X][^\x07\x1b]*(?:\x07|\x1b\\|$)|\x1b[ -/]*[0-~]?|([\r\n\b])|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|([^\x00-\x08\x0a-\x1f\x7f]+)/g;
// What a program moves to beyond this is left out, so that its output cannot fill the memory.
const WIDEST = 300;

type Cells = { chars: string[]; styles: (AnsiStyle | undefined)[] };

/** What a terminal of any width would show after a program printed this. */
export function readAnsi(text: string): AnsiRun[] {
  // Nearly all output is plain.
  if (!/[\x00-\x08\x0b-\x1f\x7f]/.test(text.replaceAll("\r\n", "\n")))
    return text ? [{ text: text.replaceAll("\r\n", "\n") }] : [];
  let screen: Cells[] = [{ chars: [], styles: [] }];
  let row = 0;
  let column = 0;
  let cleared = false;
  let style: AnsiStyle | undefined;
  const move = (to: number) => {
    row = Math.max(0, to);
    while (screen.length <= row) screen.push({ chars: [], styles: [] });
  };
  for (const [, parameters, final, control, printed] of text.matchAll(tokens)) {
    if (control === "\n") {
      move(row + 1);
      column = 0;
    } else if (control === "\r") column = 0;
    else if (control === "\b") column = Math.max(0, column - 1);
    else if (final) {
      const [first, second] = parameters.split(";").map(Number);
      const count = first || 1;
      const { chars, styles } = screen[row];
      if (final === "m") style = restyle(style, parameters);
      else if (final === "A") move(row - count);
      else if (final === "B") move(Math.min(row + count, screen.length - 1));
      else if (final === "C") column = Math.max(column, Math.min(column + count, WIDEST));
      else if (final === "D") column = Math.max(0, column - count);
      else if (final === "G") column = Math.min(count, WIDEST) - 1;
      else if (final === "K" && first !== 1) {
        chars.length = first === 2 ? 0 : Math.min(chars.length, column);
        styles.length = chars.length;
      } else if (final === "J" && first >= 2) {
        screen = [{ chars: [], styles: [] }];
        row = column = 0;
        cleared = true;
      } else if (final === "J" && !first) {
        screen.length = row + 1;
        chars.length = styles.length = Math.min(chars.length, column);
      } else if (final === "H" && cleared) {
        // Where the screen starts is only known once the program cleared it.
        move(Math.min(count, WIDEST) - 1);
        column = Math.min(second || 1, WIDEST) - 1;
      }
    } else if (printed) {
      const { chars, styles } = screen[row];
      while (chars.length < column) {
        chars.push(" ");
        styles.push(undefined);
      }
      for (const char of printed) {
        chars[column] = char;
        styles[column++] = style;
      }
    }
  }
  const runs: AnsiRun[] = [];
  const add = (text: string, style?: AnsiStyle) => {
    const last = runs.at(-1);
    if (last && last.style === style) last.text += text;
    else runs.push(style ? { text, style } : { text });
  };
  screen.forEach(({ chars, styles }, index) => {
    if (index) add("\n");
    chars.forEach((char, i) => add(char, styles[i]));
  });
  return runs;
}
