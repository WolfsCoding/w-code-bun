// Follows the webhook fields of T3 Code's ScheduledTasksSettings.
import { Plus, X } from "@w-code/icons";
import { maxFilters } from "@w-code/tasks/template";
import type { WebhookSignature } from "@w-code/tasks/schedule";
import { t } from "../i18n";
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
const checks = () =>
  [
    ["none", t("Not checked")],
    ["hex", t("HMAC-SHA256 as hex")],
    ["base64", t("HMAC-SHA256 as base64")],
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
          <span className="pj-picker-label">{t("Duplicate key (optional)")}</span>
          <TextField
            {...text}
            code
            placeholder="{{headers.x-github-delivery}}"
            maxLength={500}
            value={duplicateKey}
            onChange={(e) => change({ duplicateKey: e.target.value })}
          />
        </label>
        <p className="st-note">{t("Requests with the same key start only one run within 7 days.")}</p>
      </div>
      <div className="st-field" role="group" aria-label={t("Signature")}>
        <span className="pj-picker-label">{t("Signature")}</span>
        <Select
          label={t("Signature check")}
          value={signature?.encoding ?? "none"}
          options={checks()}
          onChange={(encoding) =>
            change({
              signature: encoding === "none" ? undefined : { ...(signature ?? usual), encoding },
            })
          }
        />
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
            <label className="st-field">
              <span className="st-note">{t("Signing secret")}</span>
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
