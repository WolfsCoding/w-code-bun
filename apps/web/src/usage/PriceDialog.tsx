import { useRef, useState, type FormEvent } from "react";
import { Plus, X } from "@w-code/icons";
import { modelPattern } from "@w-code/preferences";
import { countedAs, maxOwnPrices, parsePrice, type OwnPrices } from "@w-code/preferences/prices";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { SuggestInput } from "../ui/Select";
import { TextField } from "../ui/TextField";

const fields = [
  { part: "input", label: "Input", optional: false },
  { part: "output", label: "Output", optional: false },
  { part: "cacheRead", label: "Cache read", optional: true },
  { part: "cacheWrite", label: "Cache write", optional: true },
] as const;
type Part = (typeof fields)[number]["part"];
/** With a model in `as`, the prices are kept while the form is open but not saved. */
type Draft = { id: number; model: string; as: string } & Record<Part, string>;

/** The prices a form holds, or what is wrong with its first bad row. Rows left empty do not count. */
function read(drafts: Draft[]): { prices: OwnPrices } | { id: number; problem: string } {
  const prices: OwnPrices = {};
  for (const draft of drafts) {
    const model = draft.model.trim();
    const as = draft.as.trim();
    const typed = fields.filter(({ part }) => draft[part].trim());
    if (!model && !as && !typed.length) continue;
    const problem = (text: string) => ({ id: draft.id, problem: text });
    if (!model) return problem("Enter a model ID.");
    if (!modelPattern.test(model)) return problem("This is not a model ID.");
    if (Object.hasOwn(prices, model)) return problem("This model already has a row.");
    if (as) {
      if (!modelPattern.test(as)) return problem("Map to a model ID.");
      if (as === model) return problem("Map to a different model.");
      prices[model] = { as };
      continue;
    }
    const values = Object.fromEntries(typed.map(({ part }) => [part, parsePrice(draft[part])]));
    if (typed.some(({ part }) => values[part] === undefined))
      return problem("Enter prices as dollars, like 2.50.");
    const { input, output, ...cache } = values;
    if (input === undefined || output === undefined)
      return problem("Enter an input and an output price. Use 0 for a free model.");
    prices[model] = { input, output, ...cache };
  }
  const circle = drafts.find(
    ({ model, as }) => as.trim() && countedAs(prices, model.trim()) === model.trim(),
  );
  if (circle) return { id: circle.id, problem: "These mappings lead back to the same model." };
  return { prices };
}

export function PriceDialog({
  prices,
  model,
  models,
  save,
  close,
}: {
  prices: OwnPrices;
  /** Opens with a row for this model. */
  model?: string;
  /** The models with usage, as suggestions. */
  models: string[];
  save: (prices: OwnPrices) => void;
  close: () => void;
}) {
  const next = useRef(0);
  const blank = (model = ""): Draft => ({
    id: next.current++,
    model,
    as: "",
    input: "",
    output: "",
    cacheRead: "",
    cacheWrite: "",
  });
  const [drafts, setDrafts] = useState(() => {
    const own = Object.entries(prices)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([model, price]) => {
        const draft = blank(model);
        if ("as" in price) return { ...draft, as: price.as };
        for (const { part } of fields) draft[part] = price[part]?.toString() ?? "";
        return draft;
      });
    return own.length && (!model || Object.hasOwn(prices, model)) ? own : [...own, blank(model)];
  });
  const [failed, fail] = useState<{ id: number; problem: string }>();
  function edit(id: number, patch: Partial<Draft>) {
    fail(undefined);
    setDrafts((drafts) => drafts.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)));
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const result = read(drafts);
    if ("problem" in result) return fail(result);
    save(result.prices);
    close();
  }
  return (
    <Modal
      label="Custom model prices"
      className="wc-confirm us-prices"
      dismissable={false}
      close={close}
    >
      <form onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>Custom model prices</h2>
          <p>
            US dollars per million tokens, for all past and future usage. They replace the list price. A
            model without a row here uses its list price. The usage of a mapped model counts as the model
            it maps to.
          </p>
        </div>
        <div className="us-price-rows">
          <div className="us-price" aria-hidden="true">
            <span>Model ID</span>
            <span>Map to</span>
            {fields.map(({ part, label }) => (
              <span key={part}>{label}</span>
            ))}
            <span />
          </div>
          {drafts.map((draft) => {
            const name = draft.model.trim() || "new model";
            const wrong = failed?.id === draft.id;
            return (
              <div key={draft.id} className="us-price" role="group" aria-label={"Prices of " + name}>
                <SuggestInput
                  label="Model ID"
                  placeholder="Model ID"
                  maxLength={200}
                  aria-invalid={wrong}
                  data-initial-focus={draft === drafts.at(-1) && !draft.model ? true : undefined}
                  value={draft.model}
                  suggestions={models}
                  onValue={(model) => edit(draft.id, { model })}
                />
                <SuggestInput
                  label="Map to"
                  placeholder="Map to (optional)"
                  maxLength={200}
                  aria-invalid={wrong}
                  value={draft.as}
                  suggestions={models.filter((other) => other !== draft.model.trim())}
                  onValue={(as) => edit(draft.id, { as })}
                />
                {draft.as.trim() ? (
                  <span className="us-counted-as clip">Counted as {draft.as.trim()}</span>
                ) : (
                  fields.map(({ part, label, optional }) => (
                    <TextField
                      key={part}
                      inputMode="decimal"
                      autoComplete="off"
                      maxLength={20}
                      aria-label={label + " price"}
                      aria-invalid={wrong}
                      data-initial-focus={
                        part === "input" && draft.model && draft.model === model ? true : undefined
                      }
                      placeholder={optional ? "Input price" : "0.00"}
                      value={draft[part]}
                      onChange={(e) => edit(draft.id, { [part]: e.target.value })}
                    />
                  ))
                )}
                <button
                  type="button"
                  data-tip
                  aria-label={"Remove the prices of " + name}
                  onClick={() => {
                    fail(undefined);
                    setDrafts(drafts.filter((other) => other !== draft));
                  }}
                >
                  <X />
                </button>
                {wrong && <p role="alert">{failed.problem}</p>}
              </div>
            );
          })}
          <button
            type="button"
            className="us-price-add"
            disabled={drafts.length >= maxOwnPrices}
            onClick={() => setDrafts([...drafts, blank()])}
          >
            <Plus />
            Add model price
          </button>
        </div>
        <DialogActions>
          <DialogButton onClick={close}>Cancel</DialogButton>
          <DialogButton type="submit" variant="primary">
            Save prices
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}
