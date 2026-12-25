import { ColorPicker } from "../ui/ColorPicker";
import { readHex } from "../ui/color";
import { Select } from "../ui/Select";
import { Slider } from "../ui/Slider";
import { TextField } from "../ui/TextField";

type Field = { property: string; label: string } & (
  { kind: "list"; values: string[] } | { kind: "pixels" | "text" | "color" | "part" }
);
const fields: Field[] = [
  {
    property: "font-family",
    label: "Font",
    kind: "list",
    values: ["system-ui", "sans-serif", "serif", "monospace"],
  },
  { property: "font-size", label: "Font size", kind: "pixels" },
  {
    property: "font-weight",
    label: "Font weight",
    kind: "list",
    values: ["300", "400", "500", "600", "700", "800", "900"],
  },
  { property: "line-height", label: "Line height", kind: "text" },
  { property: "color", label: "Text", kind: "color" },
  { property: "background-color", label: "Background", kind: "color" },
  { property: "opacity", label: "Opacity", kind: "part" },
  { property: "border-radius", label: "Radius", kind: "pixels" },
  { property: "border-color", label: "Border", kind: "color" },
  { property: "border-width", label: "Border width", kind: "pixels" },
  { property: "width", label: "Width", kind: "pixels" },
  { property: "height", label: "Height", kind: "pixels" },
  { property: "padding", label: "Padding", kind: "text" },
  { property: "margin", label: "Margin", kind: "text" },
  { property: "gap", label: "Gap", kind: "text" },
];
const swatches = ["#000000", "#ffffff", "#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#8b5cf6"];
/** Bare numbers are pixels everywhere but in a line height, where they are a multiple. */
const withUnits = (property: string, value: string) =>
  property === "line-height" ? value : value.replace(/(?<![\w.%-])-?\d*\.?\d+(?![\w.%])/g, "$&px");

/** Tries styles out on the marked elements. */
export function StylePanel({
  styles,
  change,
}: {
  styles: Record<string, string>;
  change: (property: string, value: string) => void;
}) {
  function control(field: Field) {
    const { property, label, kind } = field;
    const value = styles[property] ?? "";
    switch (kind) {
      case "list":
        return (
          <Select
            label={label}
            value={value}
            options={field.values.map((item) => [item, item] as const)}
            onChange={(next) => change(property, next)}
          />
        );
      case "color":
        return (
          <ColorPicker
            label={label}
            value={readHex(value) ?? "#000000"}
            swatches={swatches}
            onChange={(next) => change(property, next)}
            onOpen={() => () => change(property, value)}
          />
        );
      case "part":
        return (
          <Slider
            aria-label={label}
            min={0}
            max={1}
            step={0.05}
            defaultValue={value}
            onChange={(e) => change(property, e.target.value)}
          />
        );
      default: {
        const pixels = kind === "pixels";
        const number = parseFloat(value);
        return (
          <TextField
            size="sm"
            type={pixels ? "number" : "text"}
            aria-label={label}
            min={0}
            spellCheck={false}
            defaultValue={pixels ? (isNaN(number) ? "" : Math.round(number * 100) / 100) : value}
            onChange={(e) => {
              const typed = e.target.value.trim();
              if (typed) change(property, withUnits(property, typed));
            }}
          />
        );
      }
    }
  }
  return (
    <div className="wb-styles scroll" role="group" aria-label="Styles">
      {fields.map((field) => (
        <div key={field.property}>
          <span>{field.label}</span>
          {control(field)}
        </div>
      ))}
    </div>
  );
}
