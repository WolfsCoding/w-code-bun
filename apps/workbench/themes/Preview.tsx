import type { CSSProperties } from "react";
import type { Appearance, Colors, Palette } from "../../../packages/themes";

const shown = [
  "canvas",
  "sidebar",
  "surface",
  "accent",
  "accentSurface",
  "messageSurface",
  "messageAction",
] as const satisfies (keyof Colors)[];
const swatches = ({ colors }: Palette) =>
  Object.fromEntries(shown.map((role) => ["--p-" + role, colors[role]])) as CSSProperties;

export function Circle({ palette, mode }: { palette: Palette; mode: Appearance }) {
  return <span aria-hidden className={"theme-circle " + mode} style={swatches(palette)} />;
}
export function Wireframe({ panes }: { panes: Palette[] }) {
  return (
    <span aria-hidden className="theme-frame">
      {panes.map((palette, index) => (
        <span key={index} style={swatches(palette)}>
          {Array.from({ length: 9 }, (_, part) => (
            <i key={part} />
          ))}
        </span>
      ))}
    </span>
  );
}
