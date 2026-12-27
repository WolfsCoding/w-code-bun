// Adapted from T3 Code's SettingsFontPreviews and PanelAnimationsPreview. See licenses/t3code.txt.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { fontPattern, type Preferences } from "@w-code/preferences";
import type { Look } from "@w-code/themes";
import { Code } from "@w-code/editor/language/widgets";
import { PromptEditor } from "../chat/PromptEditor";
import { terminalTheme } from "../themes/palette";
import { SuggestInput } from "../ui/Select";
import { t } from "../i18n";
import { terminalFont } from "./look";
import type { FontKey } from "./catalog";
import "./appearance.css";

export function PanelPreview() {
  const [open, toggle] = useState(true);
  return (
    <button
      className="pref-panel-preview"
      aria-label={t("Replay panel animation preview")}
      data-open={open}
      onClick={() => toggle(!open)}
    >
      <span />
      <span>
        <i />
        <i />
        <i />
        <b />
      </span>
      <span />
    </button>
  );
}

const common = [
  "Inter",
  "Segoe UI",
  "Arial",
  "Georgia",
  "Verdana",
  "Cascadia Code",
  "Cascadia Mono",
  "Consolas",
  "JetBrains Mono",
  "Menlo",
  "Courier New",
  "Liberation Mono",
];
function measure(name: string) {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return { available: true, mono: true };
  const width = (family: string, text = "mmMWli10O@ ragged") => {
    context.font = "72px " + family;
    return context.measureText(text).width;
  };
  const family = '"' + name + '"';
  return {
    available: ["monospace", "serif", "sans-serif"].some(
      (generic) => width(family + ", " + generic) !== width(generic),
    ),
    mono: width(family, "iii") === width(family, "WWW"),
  };
}

export function FontInput({
  label,
  value,
  placeholder,
  mono,
  save,
}: {
  label: string;
  value: string;
  placeholder: string;
  mono: boolean;
  save: (value: string) => void;
}) {
  const [draft, edit] = useState(value);
  const [problem, warn] = useState("");
  const [families, setFamilies] = useState(() =>
    common.filter((name) => {
      const font = measure(name);
      return font.available && (!mono || font.mono);
    }),
  );
  const pending = useRef<number>(undefined);
  const clear = () => window.clearTimeout(pending.current);
  useLayoutEffect(() => {
    edit(value);
    warn("");
    return clear;
  }, [value]);
  function commit(next: string) {
    clear();
    const name = next.trim();
    if (name) {
      if (!fontPattern.test(name) || !measure(name).available)
        return warn(t("This font is not installed."));
      if (mono && !measure(name).mono) return warn(t("Choose a monospace font."));
    }
    warn("");
    edit(name);
    if (name !== value) save(name);
  }
  async function discover() {
    const browser = window as Window & { queryLocalFonts?: () => Promise<{ family: string }[]> };
    if (!browser.queryLocalFonts) return;
    try {
      const fonts = await browser.queryLocalFonts();
      const names = [...new Set([...common, ...fonts.map((font) => font.family)])];
      setFamilies(
        names
          .filter((name) => {
            if (!fontPattern.test(name)) return false;
            const font = measure(name);
            return font.available && (!mono || font.mono);
          })
          .sort((a, b) => a.localeCompare(b)),
      );
    } catch {
      /* Typing a family also works without local font access. */
    }
  }
  return (
    <div className="pref-model">
      <SuggestInput
        size="sm"
        label={label}
        value={draft}
        suggestions={families}
        placeholder={placeholder}
        maxLength={200}
        aria-invalid={!!problem}
        onFocus={() => void discover()}
        onValue={(next) => {
          clear();
          edit(next);
          warn("");
          pending.current = window.setTimeout(() => commit(next), 400);
        }}
        onBlur={() => commit(draft)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            commit(draft);
          }
          if (e.key === "Escape" && draft !== value) {
            e.stopPropagation();
            e.preventDefault();
            clear();
            edit(value);
            warn("");
          }
        }}
      />
      {problem && <small role="alert">{problem}</small>}
    </div>
  );
}

function PromptPreview() {
  const [value, setValue] = useState(
    "Use $frontend-design to fix the flaky test in [surface.test.ts](apps/web/src/terminal/ghostty/surface.test.ts) and align the header with [SettingsPanels.tsx](apps/web/src/components/settings/SettingsPanels.tsx) before shipping.",
  );
  return (
    <div className="pref-prompt">
      <PromptEditor
        label={t("Prompt font preview")}
        value={value}
        onChange={setValue}
        placeholder={t("Ask anything")}
        rich
        readOnly={false}
        onKeyDown={() => false}
        onPaste={() => false}
        onSelect={() => {}}
        onBlur={() => {}}
      />
    </div>
  );
}
const sample = [
  "export function formatUser(user: User) {",
  "  return user.name.toUpperCase();",
  "  return `${user.name} <${user.email}>`; // 0O 1lI",
  "}",
];
function CodePreview() {
  return (
    <div className="pref-diff patch-code scroll" aria-label={t("Code font preview")}>
      {sample.map((text, i) => (
        <div key={i}>
          <span>{["1  1  ", "2    −", "   2 +", "3  3  "][i]}</span>
          <Code text={text} path="formatUser.ts" />
        </div>
      ))}
    </div>
  );
}
const prompt = "\x1b[1;32m→ \x1b[36mw-code \x1b[34mgit:(\x1b[31mmain\x1b[34m) \x1b[33m✗\x1b[0m ";
const transcript = [
  prompt + "bun dev",
  "",
  "  \x1b[1;32mVITE\x1b[0m \x1b[32mv7.1.1\x1b[0m  \x1b[2mready in\x1b[0m \x1b[1m1.24s\x1b[0m",
  "",
  "  \x1b[32m→\x1b[0m  Local:    \x1b[4;36mhttp://127.0.0.1:5173/\x1b[0m",
  "  \x1b[32m→\x1b[0m  Network:  \x1b[4;36mhttp://192.168.1.24:5173/\x1b[0m",
  "",
  "  \x1b[32m✓ 85 passed\x1b[0m   \x1b[33m△ 2 warnings\x1b[0m   \x1b[31m✗ 0 failed\x1b[0m",
  "",
  "  \x1b[42;30m READY \x1b[0m \x1b[2mwatching for changes, press\x1b[0m q \x1b[2mto quit\x1b[0m",
  "",
  prompt,
];
function TerminalPreview({ prefs, look }: { prefs: Preferences; look: Look }) {
  const host = useRef<HTMLDivElement>(null);
  const { fontFamily, fontSize } = terminalFont(prefs);
  useEffect(() => {
    const node = host.current!;
    const term = new Terminal({
      fontSize,
      fontFamily,
      theme: terminalTheme(look),
      rows: transcript.length,
      scrollback: 0,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(node);
    term.textarea?.setAttribute("aria-label", t("Terminal font preview"));
    const size = () => {
      const cols = fit.proposeDimensions()?.cols;
      if (cols) term.resize(cols, transcript.length);
    };
    const observer = new ResizeObserver(size);
    observer.observe(node);
    size();
    term.write(transcript.join("\r\n"));
    let length = 0;
    term.attachCustomKeyEventHandler(
      (e) => e.key !== "Tab" && e.key !== "Escape" && !e.ctrlKey && !e.metaKey,
    );
    term.onData((data) => {
      if (data === "\r") {
        term.write("\r\n" + prompt);
        length = 0;
      } else if (data === "\x7f" && length) {
        term.write("\b \b");
        length--;
      } else if (!/[\x00-\x1f\x7f]/.test(data)) {
        term.write(data);
        length += data.length;
      }
    });
    return () => {
      observer.disconnect();
      term.dispose();
    };
  }, [fontFamily, fontSize, look]);
  return <div ref={host} className="pref-terminal" />;
}
export function FontPreview({ id, prefs, look }: { id: FontKey; prefs: Preferences; look: Look }) {
  if (id === "interfaceFont" && prefs.separateFonts) return null;
  return (
    <div className="font-samples">
      {(id === "interfaceFont" || id === "promptFont") && <PromptPreview />}
      {id === "codeFont" && <CodePreview />}
      {(id === "terminalFont" || (id === "codeFont" && !prefs.separateFonts)) && (
        <TerminalPreview {...{ prefs, look }} />
      )}
    </div>
  );
}
