import { useState, useEffect } from "react";
import { ChevronDown } from "@w-code/icons";
import type { TextApi } from "@w-code/contracts";
import { refOf } from "@w-code/agents/accounts";
import { isDecided, allowsProvider } from "@w-code/policy";
import {
  isTextApi,
  textModels,
  type Preferences,
  type ModelChoice,
  type PreferencePatch,
} from "@w-code/preferences";
import { useAccounts } from "../agents/accounts";
import { call } from "../app/api";
import { t } from "../i18n";
import { Logo } from "../chat/Controls";
import { modelName } from "../chat/models";
import { useLiveModels } from "../chat/useModels";
import { usePolicy } from "../policy/Managed";
import { Switch } from "../ui/Switch";
import { Select } from "../ui/Select";
import { Picker } from "./DefaultModel";

export function SourceModel({
  guide,
  prefs,
  update,
  mixed,
  setFavorites,
}: {
  guide: boolean;
  prefs: Preferences;
  update: (patch: PreferencePatch) => void;
  mixed: boolean;
  setFavorites: (keys: string[]) => void;
}) {
  const policy = usePolicy();
  const live = useLiveModels();
  const accounts = useAccounts().filter(
    (a) =>
      a.installed &&
      (prefs.providerOverrides[a.id] ?? a.enabled) &&
      allowsProvider(policy, a.provider) &&
      (a.provider === "codex" || a.provider === "claude"),
  );
  const [apis, setApis] = useState<TextApi[]>([]);
  const [anchor, open] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (guide || policy?.limits.providers) return;
    let current = true;
    call("textApis").then(
      (list) => current && setApis(list),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [guide, policy]);
  const writer = prefs.sourceControlModel;
  const selected = guide
    ? prefs.guideProvider === "text"
      ? null
      : {
          provider: prefs.guideProvider,
          account: prefs.guideAccount || undefined,
          model: prefs.guideModel,
          effort: prefs.guideEffort,
        }
    : writer;
  const selection = selected && !isTextApi(selected) ? selected : undefined;
  const api = apis.find((item) => item.id === selected);
  const label = t(guide ? "Review guide model" : "Source control writer model");
  const locked = guide
    ? (["guideProvider", "guideModel", "guideAccount", "guideEffort"] as const).some((key) =>
        isDecided(policy, key),
      )
    : isDecided(policy, "sourceControlModel");
  function save(choice: Preferences["sourceControlModel"]) {
    if (!guide) return update({ sourceControlModel: choice });
    if (!choice)
      return update({ guideProvider: "text", guideAccount: "", guideModel: "", guideEffort: "" });
    if (typeof choice !== "string" && (choice.provider === "codex" || choice.provider === "claude"))
      update({
        guideProvider: choice.provider,
        guideAccount: choice.account ?? "",
        guideModel: choice.model,
        guideEffort: choice.effort,
      });
  }
  function seed(): Preferences["sourceControlModel"] {
    if (
      guide &&
      writer &&
      typeof writer !== "string" &&
      accounts.some((a) => a.id === (writer.account ?? writer.provider))
    )
      return writer;
    if (apis.some((a) => a.id === prefs.textProvider) && isTextApi(prefs.textProvider))
      return prefs.textProvider;
    const account =
      accounts.find((a) => a.id === (prefs.textAccount || prefs.textProvider)) ?? accounts[0];
    if (!account) return apis[0]?.id ?? null;
    const provider = account.provider === "claude" ? "claude" : "codex";
    return {
      ...refOf(account),
      model: prefs[provider === "codex" ? "codexTextModel" : "claudeTextModel"] || textModels[provider],
      effort: prefs.textEffort,
    };
  }
  return (
    <>
      {(selected || mixed) && (
        <div className="pj-model">
          <button
            className="pref-action"
            aria-label={label}
            disabled={locked}
            aria-expanded={!!anchor}
            onClick={(e) => open(e.currentTarget)}
          >
            {selection && !mixed && <Logo id={selection.provider} />}
            <span className="clip">
              {mixed
                ? t("Mixed")
                : selection
                  ? modelName(selection, live)
                  : api
                    ? api.label + " · " + api.model
                    : t("Choose model")}
            </span>
            <ChevronDown />
          </button>
          {selection && !mixed && (
            <Select
              label={label + " " + t("Reasoning effort")}
              disabled={locked}
              value={selection.effort}
              options={[
                ["", t("Default effort")],
                ["low", t("Low")],
                ["medium", t("Medium")],
                ["high", t("High")],
              ]}
              onChange={(effort) => save({ ...selection, effort: effort as ModelChoice["effort"] })}
            />
          )}
          {anchor && (
            <Picker
              {...{ anchor, selection, setFavorites }}
              generators={apis}
              overrides={prefs.providerOverrides}
              favorites={prefs.favoriteModels}
              order={prefs.modelOrder}
              pickApi={(item) => save(item.id)}
              pick={({ provider, account, id }) =>
                save({ provider, ...(account && { account }), model: id, effort: "" })
              }
              close={() => open(null)}
            />
          )}
        </div>
      )}
      <Switch
        label={t(
          guide ? "Use a separate review guide model" : "Use a separate source control writer model",
        )}
        checked={!!selected && !mixed}
        disabled={locked || (!selected && !seed())}
        onChange={(enabled) => save(enabled ? seed() : null)}
      />
    </>
  );
}
