import { useState } from "react";
import { ChevronDown } from "@w-code/icons";
import { Popover } from "../ui/popover";
import { plural } from "./model";

/** Picks the models that count. `models` are the ones with usage, by the ID they were used with. */
export function ModelFilter({
  models,
  hidden,
  change,
}: {
  models: string[];
  hidden: string[];
  change: (hidden: string[]) => void;
}) {
  const [anchor, open] = useState<HTMLElement | null>(null);
  const shown = models.filter((model) => !hidden.includes(model));
  const all = shown.length === models.length;
  // A model without usage at the moment keeps its choice.
  const others = hidden.filter((model) => !models.includes(model));
  return (
    <>
      <button
        type="button"
        className="wc-select"
        aria-label="Models"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => open(anchor ? null : e.currentTarget)}
      >
        <span className="clip">
          {all ? "All models" : `${shown.length} of ${plural(models.length, "model")}`}
        </span>
        <ChevronDown />
      </button>
      {anchor && (
        <Popover
          anchor={anchor}
          align="start"
          label="Models that count"
          className="us-models-filter"
          onClose={() => open(null)}
        >
          <label className="row">
            <input
              type="checkbox"
              className="wc-check"
              checked={all}
              ref={(el) => {
                if (el) el.indeterminate = !all && shown.length > 0;
              }}
              onChange={() => change(all ? [...others, ...models] : others)}
            />
            All models
          </label>
          <hr />
          {models.map((model) => (
            <label key={model} className="row">
              <input
                type="checkbox"
                className="wc-check"
                checked={!hidden.includes(model)}
                onChange={(e) =>
                  change(
                    e.target.checked ? hidden.filter((other) => other !== model) : [...hidden, model],
                  )
                }
              />
              {model || "Models the CLI did not name"}
            </label>
          ))}
        </Popover>
      )}
    </>
  );
}
