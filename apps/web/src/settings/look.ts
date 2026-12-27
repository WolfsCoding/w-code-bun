import type { CSSProperties } from "react";
import type { Preferences } from "@w-code/preferences";
import "./look.css";
import "../ui/motion.css";

const chatWidths = { comfortable: "736px", wide: "1152px", full: "100cqw" };
// The stylesheets name their own fallback, so an empty setting keeps the font each place had.
const family = (font: string, fallback: string) => (font ? `"${font}", ${fallback}` : undefined);

export function terminalFont(p: Preferences) {
  const mono = 'Consolas, "Cascadia Mono", monospace';
  const font = p.separateFonts ? p.terminalFont : p.codeFont;
  return {
    fontFamily: family(font, mono) ?? mono,
    fontSize: p.separateFonts ? p.terminalFontSize : p.fontSize,
  };
}

/** The attributes of the workbench element that its stylesheets read. */
export function appearance(p: Preferences) {
  const animated = p.panelAnimations > 0 && !p.reducedMotion;
  const interfaceFont = family(p.interfaceFont, 'Inter, "Segoe UI", sans-serif');
  const promptFont = family(p.promptFont, `${interfaceFont ?? "Inter"}, sans-serif`);
  return {
    "data-reduced-motion": p.reducedMotion,
    "data-html-preview-width": p.htmlPreviewWidth,
    "data-interface-size": p.chatFontSize === 14 ? undefined : p.chatFontSize,
    "data-word-wrap": p.wordWrap || undefined,
    "data-diff-colors": p.diffColors,
    "data-contrast": p.contrast === 100 ? undefined : p.contrast,
    "data-font-smoothing": p.fontSmoothing ? "" : undefined,
    "data-panel-animations": animated ? "" : undefined,
    style: {
      "--contrast-base": Math.min(p.contrast, 100) + "%",
      "--contrast-boost": Math.max(p.contrast - 100, 0) + "%",
      "--contrast-edge": Math.max(p.contrast - 100, 0) / 4 + "%",
      "--glass-opacity": p.glassOpacity + "%",
      "--chat-width": chatWidths[p.chatWidth],
      "--panel-duration": p.panelAnimations + "ms",
      "--font-ui": interfaceFont,
      "--interface-size": p.chatFontSize + "px",
      "--font-mono": family(p.codeFont, "Consolas, monospace"),
      "--font-prompt": p.separateFonts && promptFont ? promptFont : interfaceFont,
      "--prompt-size": (p.separateFonts ? p.promptFontSize : p.chatFontSize) + "px",
      "--code-size": p.fontSize + "px",
    } as CSSProperties,
  };
}
