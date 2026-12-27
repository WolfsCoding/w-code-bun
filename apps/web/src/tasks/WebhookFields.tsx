// Follows the webhook fields of T3 Code's ScheduledTasksSettings.
import { Plus, X } from "@w-code/icons";
import { maxFilters } from "@w-code/tasks/template";
import type { WebhookSignature } from "@w-code/tasks/schedule";
import { Switch } from "../ui/Switch";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";
import type { Draft, FilterDraft } from "./model";

const tests = () =>
  [
    ["equals", "is"],
    ["notEquals", "is not"],
    ["in", "is one of"],
    ["startsWith", "starts with"],
    ["exists", "exists"],
  ] as const;
// What GitHub and many others send.
const usual: WebhookSignature = { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=" };

const text = { type: "text", autoComplete: "off", spellCheck: false } as const;
type FilterProps = {
  filters: FilterDraft[];
  /** What a path and a value can look like, and what the filters do. */
  hint: { path: string; value: string; note: string };
  change: (patch: Pick<Draft, "filters">) => void;
};
export function FilterFields({ filters, hint, change }: FilterProps) {
  const editFilter = (index: number, patch: Partial<FilterDraft>) =>
    change({ filters: filters.map((filter, i) => (i === index ? { ...filter, ...patch } : filter)) });
  return (
    <div className="st-field" role="group" aria-label="Filters">
      <span className="pj-picker-label">Filters (optional)</span>
      {filters.map((filter, i) => {
        const n = i + 1;
        return (
          <div key={i} className="st-filter">
            <TextField
              {...text}
              aria-label={`Filter ${n} path`}
              placeholder={hint.path}
              maxLength={200}
              value={filter.path}
              onChange={(e) => editFilter(i, { path: e.target.value })}
            />
            <Select
              label={`Filter ${n} test`}
              value={filter.op}
              options={tests()}
              onChange={(op) => editFilter(i, { op })}
            />
            {filter.op !== "exists" && (
              <TextField
                {...text}
                aria-label={`Filter ${n} value`}
                placeholder={filter.op === "in" ? hint.value : hint.value.split(",")[0]}
                maxLength={2000}
                value={filter.value}
                onChange={(e) => editFilter(i, { value: e.target.value })}
              />
            )}
            <button
              type="button"
              data-tip
              aria-label={`Remove filter ${n}`}
              onClick={() => change({ filters: filters.filter((_, at) => at !== i) })}
            >
              <X />
            </button>
          </div>
        );
      })}
      {filters.length < maxFilters && (
        <button
          type="button"
          className="pref-action"
          onClick={() => change({ filters: [...filters, { path: "", op: "in", value: "" }] })}
        >
          <Plus />
          Add filter
        </button>
      )}
      <p className="st-note">{hint.note}</p>
    </div>
  );
}

type Props = {
  draft: Draft;
  /** Whether the task has a signing secret already. */
  signed: boolean;
  change: (patch: Partial<Draft>) => void;
};
export function WebhookFields({ draft, signed, change }: Props) {
  const { filters, signature, secret, duplicateKey } = draft;
  const sign = (patch: Partial<WebhookSignature>) => change({ signature: { ...signature!, ...patch } });
  return (
    <>
      <p className="st-note">
        {
          "Each request runs the prompt. Use {{body.path}}, {{headers.name}}, {{query.name}}, {{body}} or {{request}} in the prompt. Only what it names reaches the agent."
        }
      </p>
      <label className="st-field">
        <span className="pj-picker-label">
          Skip requests older than <small>minutes, optional</small>
        </span>
        <TextField
          type="number"
          min={1}
          max={1440}
          aria-label="Skip requests older than"
          placeholder="Run every request"
          value={draft.maxDeliveryAgeMinutes}
          onChange={(e) => change({ maxDeliveryAgeMinutes: e.target.value })}
        />
      </label>
      <FilterFields
        filters={filters}
        hint={{
          path: "body.action",
          value: "opened, reopened",
          note: "Only requests that pass every filter start a run.",
        }}
        change={change}
      />
      <div className="st-field">
        <label className="st-field">
          <span className="pj-picker-label">Duplicate request key</span>
          <TextField
            {...text}
            code
            placeholder="{{headers.delivery-id}}"
            maxLength={500}
            value={duplicateKey}
            onChange={(e) => change({ duplicateKey: e.target.value })}
          />
        </label>
        <p className="st-note">Requests with the same key start only one run within 7 days.</p>
      </div>
      <label className="st-field">
        <span className="pj-picker-label">
          Coalesce key <small>template, optional</small>
        </span>
        <TextField
          {...text}
          code
          placeholder="{{body.id}}"
          aria-label="Coalesce key"
          maxLength={500}
          value={draft.coalesceKey}
          onChange={(e) => change({ coalesceKey: e.target.value })}
        />
      </label>
      <div className="st-field">
        <label className="st-field">
          <span className="pj-picker-label">
            Coalesce window <small>seconds, 10–3600</small>
          </span>
          <TextField
            type="number"
            min={10}
            max={3600}
            placeholder="120"
            aria-label="Coalesce window"
            value={draft.coalesceWindowSeconds}
            onChange={(e) => change({ coalesceWindowSeconds: e.target.value })}
          />
        </label>
        <p className="st-note">
          Coalescing runs the latest payload once when the window from the first delivery closes. Empty
          keys run normally.
        </p>
      </div>
      <div className="st-field" role="group" aria-label="Signature">
        <div className="st-line">
          <div>
            <span className="pj-picker-label">Require signature</span>
            <p className="st-note">Reject requests without a valid HMAC-SHA256 signature of the body.</p>
          </div>
          <Switch
            label="Require signature"
            checked={!!signature}
            onChange={(enabled) => change({ signature: enabled ? usual : undefined })}
          />
        </div>
        {signature && (
          <>
            <div className="st-pair">
              <label className="st-field">
                <span className="st-note">Header</span>
                <TextField
                  {...text}
                  maxLength={100}
                  value={signature.header}
                  onChange={(e) => sign({ header: e.target.value })}
                />
              </label>
              <label className="st-field">
                <span className="st-note">Prefix</span>
                <TextField
                  {...text}
                  placeholder="None"
                  maxLength={50}
                  value={signature.prefix}
                  onChange={(e) => sign({ prefix: e.target.value })}
                />
              </label>
            </div>
            <div className="st-pair">
              <div className="st-field">
                <span className="pj-picker-label">Encoding</span>
                <Select
                  label="Encoding"
                  options={
                    [
                      ["hex", "hex"],
                      ["base64", "base64"],
                    ] as const
                  }
                  value={signature.encoding}
                  onChange={(encoding) => sign({ encoding })}
                />
              </div>
              <label className="st-field">
                <span className="pj-picker-label">Secret</span>
                <TextField
                  type="password"
                  autoComplete="new-password"
                  maxLength={1000}
                  placeholder={signed ? "Saved. Type to replace it." : "The one its sender signs with"}
                  value={secret}
                  onChange={(e) => change({ secret: e.target.value })}
                />
              </label>
            </div>
          </>
        )}
        <p className="st-note">
          {signature
            ? "Requests whose body was not signed with this secret start nothing."
            : "Whoever has the URL can start a run. A signature also proves who sent the request."}
        </p>
      </div>
    </>
  );
}
