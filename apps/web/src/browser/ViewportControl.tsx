import { RotateCw } from "@w-code/icons";
import { presetSize, sizeKey, validViewport, viewportPresets } from "@w-code/browser/types";
import { t } from "../i18n";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";

export function ViewportControl({
  value,
  save,
  disabled,
}: {
  value: string;
  save: (value: string) => void;
  disabled: boolean;
}) {
  const size = presetSize(value);
  const preset = viewportPresets.find(({ id }) => id === value.split(":")[0]);
  const rotate = () => {
    if (!size) return;
    if (preset) save(value === preset.id ? preset.id + ":rotated" : preset.id);
    else save(sizeKey({ width: size.height, height: size.width }));
  };
  function dimension(axis: "width" | "height") {
    if (!size) return;
    const previous = String(size[axis]);
    return (
      <TextField
        key={axis + previous}
        size="sm"
        aria-label={axis === "width" ? t("Default viewport width") : t("Default viewport height")}
        defaultValue={previous}
        inputMode="numeric"
        disabled={disabled}
        maxLength={4}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            e.preventDefault();
            e.currentTarget.value = previous;
          }
          if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
        }}
        onBlur={({ currentTarget }) => {
          const next = { ...size, [axis]: Number(currentTarget.value) };
          if (!/^\d+$/.test(currentTarget.value) || !validViewport(next) || next[axis] === size[axis])
            currentTarget.value = previous;
          else save(sizeKey(next));
        }}
      />
    );
  }
  return (
    <div className="pref-viewport">
      <div className="pref-choice">
        <Select<string>
          label={t("Default browser viewport")}
          align="end"
          disabled={disabled}
          value={preset?.id ?? (size ? "responsive" : "fill")}
          shown={preset?.label}
          options={[
            ["fill", t("Fill panel")],
            ["responsive", t("Responsive")],
            ...viewportPresets.map(
              ({ id, label, width, height }, index) =>
                [
                  id,
                  label,
                  undefined,
                  { heading: index === 0 ? t("Standard") : undefined, detail: width + " × " + height },
                ] as const,
            ),
          ]}
          onChange={(next) =>
            save(next === "responsive" ? sizeKey(size ?? { width: 1280, height: 800 }) : next)
          }
        />
      </div>
      {size && (
        <div className="row">
          {dimension("width")} × {dimension("height")}
          <button
            disabled={disabled}
            data-tip={t("Rotate")}
            aria-label={size.height >= size.width ? t("Rotate to landscape") : t("Rotate to portrait")}
            onClick={rotate}
          >
            <RotateCw />
          </button>
        </div>
      )}
    </div>
  );
}
