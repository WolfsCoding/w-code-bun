import { useEffect, useState, type FormEvent } from "react";
import { Pencil, Plus, Trash2 } from "@w-code/icons";
import { accountId, accountName, refOf } from "@w-code/agents/accounts";
import type { Model } from "@w-code/agents/catalog";
import { findModel } from "@w-code/agents/modelOptions";
import { customModelsOf, modelKey, type CustomModel } from "@w-code/agents/ownModels";
import { modelPattern, type Preferences } from "@w-code/preferences";
import type { ShownAccount } from "../agents/accounts";
import { loadModels, useLiveModels } from "../chat/useModels";
import { Modal } from "../ui/dialogs";
import { Switch } from "../ui/Switch";
import { TextField } from "../ui/TextField";
import { Choice } from "./Controls";

type Entry = { id: string; name: string; like?: string };
type FormProps = {
  /** The custom model to change, or undefined for a new one. */
  entry?: Entry;
  reported: readonly Model[];
  taken: readonly Entry[];
  save: (entry: Entry) => void;
  cancel: () => void;
};
function ModelForm({ entry, reported, taken, save, cancel }: FormProps) {
  const [id, setId] = useState(entry?.id ?? "");
  const [name, setName] = useState(entry?.name ?? "");
  const [like, setLike] = useState(entry?.like ?? "");
  const [problem, setProblem] = useState("");
  const text = { type: "text", autoComplete: "off", spellCheck: false };
  function submit(e: FormEvent) {
    e.preventDefault();
    const model = id.trim();
    const wrong = entry
      ? undefined
      : !model
        ? "Enter a model ID."
        : !modelPattern.test(model)
          ? "Use only letters, digits and . _ : @ / [ ] - in a model ID."
          : findModel(reported, model)
            ? "The CLI already lists this model."
            : taken.some((other) => other.id === model) && "You already added this model.";
    if (wrong) return setProblem(wrong);
    save({ id: model, name: name.trim() || model, ...(like && { like }) });
  }
  return (
    <form
      className="model-form"
      aria-label={entry ? `Edit ${entry.name}` : "Add custom model"}
      noValidate
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        // Escape leaves the form first; the dialog's turn comes after.
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }}
    >
      {!entry && (
        <label className="pj-picker-field">
          <span className="pj-picker-label">Model ID</span>
          <TextField
            {...text}
            autoFocus
            code
            maxLength={200}
            aria-invalid={!!problem}
            value={id}
            onChange={(e) => {
              setId(e.target.value);
              setProblem("");
            }}
          />
        </label>
      )}
      <label className="pj-picker-field">
        <span className="pj-picker-label">Name</span>
        <TextField
          {...text}
          autoFocus={!!entry}
          placeholder={id.trim() || "Same as the ID"}
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {reported.length > 0 && (
        <div className="pj-picker-field">
          <span className="pj-picker-label">Reasoning levels and options</span>
          <Choice
            title="Reasoning levels and options"
            value={reported.some((model) => model.id === like) ? like : ""}
            options={{
              "": "Low, Medium and High",
              ...Object.fromEntries(reported.map((model) => [model.id, "Same as " + model.name])),
            }}
            select={setLike}
          />
        </div>
      )}
      {problem && <p role="alert">{problem}</p>}
      <div>
        <button className="pref-action">{entry ? "Save" : "Add"}</button>
        <button type="button" className="pref-action" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

type Props = {
  account: ShownAccount;
  prefs: Preferences;
  write: (patch: Partial<Preferences>) => void;
  close: () => void;
};
/** The models of one account, after T3 Code's ProviderModelsSection. */
export function ModelsDialog({ account, prefs, write, close }: Props) {
  const ref = refOf(account);
  const live = useLiveModels();
  useEffect(() => loadModels(ref), []);
  // The ID of the custom model in the form, or an empty one to add a model.
  const [editing, edit] = useState<string>();
  const { customModels, hiddenModels, favoriteModels } = prefs;
  const reported = (live[accountId(ref)] ?? []).filter((model) => !model.custom);
  const custom = customModelsOf(ref, prefs);
  const title = accountName(account) + " models";
  const done = () => edit(undefined);
  const keyed = ({ id, ...model }: Entry): CustomModel => ({ key: modelKey(ref, id), ...model });
  return (
    <Modal label={title} className="wc-confirm pj-action mcp-dialog" close={close}>
      <div className="wc-confirm-copy">
        <h2>{title}</h2>
        <p>
          Turn off the models you don't want in the model picker. A thread that uses one keeps it. Add a
          model that the CLI knows but does not list.
        </p>
      </div>
      <div className="pj-picker-body">
        <ul className="model-rows">
          {reported.map(({ id, name }) => {
            const key = modelKey(ref, id);
            const hidden = hiddenModels.includes(key);
            return (
              <li key={id}>
                <div className={hidden ? "model-hidden" : undefined}>
                  <span className="clip">{name}</span>
                  <small className="clip">{id}</small>
                </div>
                <span className="pref-control">
                  <Switch
                    label={`Show ${name} in the model picker`}
                    checked={!hidden}
                    onChange={(show) =>
                      write({
                        hiddenModels: show
                          ? hiddenModels.filter((other) => other !== key)
                          : [...hiddenModels, key],
                      })
                    }
                  />
                </span>
              </li>
            );
          })}
          {custom.map((entry) => {
            const key = modelKey(ref, entry.id);
            return (
              <li key={"custom:" + entry.id}>
                {editing === entry.id ? (
                  <ModelForm
                    entry={entry}
                    reported={reported}
                    taken={custom}
                    cancel={done}
                    save={(next) => {
                      write({
                        customModels: customModels.map((model) =>
                          model.key === key ? keyed(next) : model,
                        ),
                      });
                      done();
                    }}
                  />
                ) : (
                  <>
                    <div>
                      <span className="clip">{entry.name}</span>
                      <small className="clip">{entry.id} · Custom</small>
                    </div>
                    <button data-tip aria-label={`Edit ${entry.name}`} onClick={() => edit(entry.id)}>
                      <Pencil />
                    </button>
                    <button
                      data-tip
                      aria-label={`Remove ${entry.name}`}
                      onClick={() =>
                        write({
                          customModels: customModels.filter((model) => model.key !== key),
                          favoriteModels: favoriteModels.filter((other) => other !== key),
                        })
                      }
                    >
                      <Trash2 />
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {!reported.length && <p>The CLI of this account has not listed its models.</p>}
        {editing === "" ? (
          <ModelForm
            reported={reported}
            taken={custom}
            cancel={done}
            save={(next) => {
              write({ customModels: [...customModels, keyed(next)] });
              done();
            }}
          />
        ) : (
          <button className="pref-action model-add" onClick={() => edit("")}>
            <Plus />
            Add custom model
          </button>
        )}
      </div>
      <div className="wc-confirm-actions">
        <button data-initial-focus onClick={close}>
          Close
        </button>
      </div>
    </Modal>
  );
}
