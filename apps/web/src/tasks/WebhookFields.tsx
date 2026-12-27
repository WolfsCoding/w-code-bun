// Follows the webhook fields of T3 Code's ScheduledTasksSettings.
import { Plus, X } from "@w-code/icons";
import { maxFilters } from "@w-code/tasks/template";
import type { WebhookSignature } from "@w-code/tasks/schedule";
import { t } from "../i18n";
import { Switch } from "../ui/Switch";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";
import type { Draft, FilterDraft } from "./model";

const tests = () =>
  [
    ["equals", t("is")],
    ["notEquals", t("is not")],
    ["in", t("is one of")],
    ["startsWith", t("starts with")],
    ["exists", t("exists")],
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
    <div className="st-field" role="group" aria-label={t("Filters")}>
      <span className="pj-picker-label">{t("Filters (optional)")}</span>
      {filters.map((filter, i) => {
        const n = i + 1;
        return (
          <div key={i} className="st-filter">
            <TextField
              {...text}
              aria-label={t("Filter {n} path", { n })}
              placeholder={hint.path}
              maxLength={200}
              value={filter.path}
              onChange={(e) => editFilter(i, { path: e.target.value })}
            />
            <Select
              label={t("Filter {n} test", { n })}
              value={filter.op}
              options={tests()}
              onChange={(op) => editFilter(i, { op })}
            />
            {filter.op !== "exists" && (
              <TextField
                {...text}
                aria-label={t("Filter {n} value", { n })}
                placeholder={filter.op === "in" ? hint.value : hint.value.split(",")[0]}
                maxLength={2000}
                value={filter.value}
                onChange={(e) => editFilter(i, { value: e.target.value })}
              />
            )}
            <button
              type="button"
              data-tip
              aria-label={t("Remove filter {n}", { n })}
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
          {t("Add filter")}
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
        {t(
          "Each request runs the prompt. Use {{body.path}}, {{headers.name}}, {{query.name}}, {{body}} or {{request}} in the prompt. Only what it names reaches the agent.",
        )}
      </p>
      <label className="st-field">
        <span className="pj-picker-label">
          {t("Skip requests older than")} <small>{t("minutes, optional")}</small>
        </span>
        <TextField
          type="number"
          min={1}
          max={1440}
          aria-label={t("Skip requests older than")}
          placeholder={t("Run every request")}
          value={draft.maxDeliveryAgeMinutes}
          onChange={(e) => change({ maxDeliveryAgeMinutes: e.target.value })}
        />
      </label>
      <FilterFields
        filters={filters}
        hint={{
          path: "body.action",
          value: "opened, reopened",
          note: t("Only requests that pass every filter start a run."),
        }}
        change={change}
      />
      <div className="st-field">
        <label className="st-field">
          <span className="pj-picker-label">{t("Duplicate request key")}</span>
          <TextField
            {...text}
            code
            placeholder="{{headers.delivery-id}}"
            maxLength={500}
            value={duplicateKey}
            onChange={(e) => change({ duplicateKey: e.target.value })}
          />
        </label>
        <p className="st-note">{t("Requests with the same key start only one run within 7 days.")}</p>
      </div>
      <label className="st-field">
        <span className="pj-picker-label">
          {t("Coalesce key")} <small>{t("template, optional")}</small>
        </span>
        <TextField
          {...text}
          code
          placeholder="{{body.id}}"
          aria-label={t("Coalesce key")}
          maxLength={500}
          value={draft.coalesceKey}
          onChange={(e) => change({ coalesceKey: e.target.value })}
        />
      </label>
      <div className="st-field">
        <label className="st-field">
          <span className="pj-picker-label">
            {t("Coalesce window")} <small>{t("seconds, 10–3600")}</small>
          </span>
          <TextField
            type="number"
            min={10}
            max={3600}
            placeholder="120"
            aria-label={t("Coalesce window")}
            value={draft.coalesceWindowSeconds}
            onChange={(e) => change({ coalesceWindowSeconds: e.target.value })}
          />
        </label>
        <p className="st-note">
          {t(
            "Coalescing runs the latest payload once when the window from the first delivery closes. Empty keys run normally.",
          )}
        </p>
      </div>
      <div className="st-field" role="group" aria-label={t("Signature")}>
        <div className="st-line">
          <div>
            <span className="pj-picker-label">{t("Require signature")}</span>
            <p className="st-note">
              {t("Reject requests without a valid HMAC-SHA256 signature of the body.")}
            </p>
          </div>
          <Switch
            label={t("Require signature")}
            checked={!!signature}
            onChange={(enabled) => change({ signature: enabled ? usual : undefined })}
          />
        </div>
        {signature && (
          <>
            <div className="st-pair">
              <label className="st-field">
                <span className="st-note">{t("Header")}</span>
                <TextField
                  {...text}
                  maxLength={100}
                  value={signature.header}
                  onChange={(e) => sign({ header: e.target.value })}
                />
              </label>
              <label className="st-field">
                <span className="st-note">{t("Prefix")}</span>
                <TextField
                  {...text}
                  placeholder={t("None")}
                  maxLength={50}
                  value={signature.prefix}
                  onChange={(e) => sign({ prefix: e.target.value })}
                />
              </label>
            </div>
            <div className="st-pair">
              <div className="st-field">
                <span className="pj-picker-label">{t("Encoding")}</span>
                <Select
                  label={t("Encoding")}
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
                <span className="pj-picker-label">{t("Secret")}</span>
                <TextField
                  type="password"
                  autoComplete="new-password"
                  maxLength={1000}
                  placeholder={
                    signed ? t("Saved. Type to replace it.") : t("The one its sender signs with")
                  }
                  value={secret}
                  onChange={(e) => change({ secret: e.target.value })}
                />
              </label>
            </div>
          </>
        )}
        <p className="st-note">
          {signature
            ? t("Requests whose body was not signed with this secret start nothing.")
            : t("Whoever has the URL can start a run. A signature also proves who sent the request.")}
        </p>
      </div>
    </>
  );
}
