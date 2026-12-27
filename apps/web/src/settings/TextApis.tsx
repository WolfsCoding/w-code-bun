// Follows T3 Code's TextGeneratorsSettings.tsx in apps/web/src/components/settings.
import { useEffect, useState, type FormEvent } from "react";
import { FlaskConical, LoaderCircle, Pencil, Plus, Trash2 } from "@w-code/icons";
import type { TextApi, TextApiInput } from "@w-code/contracts";
import { t } from "../i18n";
import { call } from "../app/api";
import { usePolicy } from "../policy/Managed";
import { ConfirmDialog, DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Select, SuggestInput } from "../ui/Select";
import { Button } from "../ui/Button";
import { TextField } from "../ui/TextField";
import { Group, Row } from "./Controls";

const services = {
  openai: { kind: "openai", label: "OpenAI", url: "https://api.openai.com/v1" },
  anthropic: { kind: "anthropic", label: "Anthropic", url: "https://api.anthropic.com/v1" },
  openrouter: { kind: "openai", label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  custom: { kind: "openai", label: "", url: "" },
} as const;
type Service = keyof typeof services;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Adds a text generator, or changes the model of `saved`. */
function TextApiDialog({
  saved,
  done,
  close,
}: {
  saved?: TextApi;
  done: (apis: TextApi[]) => void;
  close: () => void;
}) {
  const [service, choose] = useState<Service>("openai");
  const [draft, setDraft] = useState({ url: "", key: "", label: "" });
  const [model, setModel] = useState(saved?.model ?? "");
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<"models" | "saving">();
  const [problem, setProblem] = useState("");
  const custom = service === "custom";
  const { kind, label, url } = services[service];
  const input: TextApiInput = {
    kind,
    label: draft.label.trim() || label,
    url: custom ? draft.url : url,
    key: draft.key.trim(),
  };
  const title = saved
    ? t("Change the model of {name}", { name: saved.label })
    : t("Add a text generator");
  async function work(state: "models" | "saving", task: () => Promise<void>) {
    if (busy) return;
    setBusy(state);
    setProblem("");
    try {
      await task();
    } catch (error) {
      setProblem(message(error));
    }
    setBusy(undefined);
  }
  const showModels = () =>
    work("models", async () => {
      const found = await call("textApiModels", saved?.id ?? input);
      setModels(found);
      if (!found.length) throw Error(t("It lists no models. Enter the ID of one."));
      // A small model is enough for these texts.
      if (!model) setModel(found.find((id) => /\b(haiku|mini|flash|nano)\b/i.test(id)) ?? found[0]);
    });
  function submit(e: FormEvent) {
    e.preventDefault();
    void work("saving", async () => {
      done(
        saved ? await call("setTextApiModel", saved.id, model) : await call("addTextApi", input, model),
      );
      close();
    });
  }
  const field = (key: keyof typeof draft, label: string, placeholder = "", type = "text") => (
    <label className="pj-picker-field st-field">
      <span className="pj-picker-label">{label}</span>
      <TextField
        type={type}
        autoComplete="off"
        spellCheck={false}
        maxLength={key === "label" ? 80 : 2000}
        placeholder={placeholder}
        value={draft[key]}
        onChange={(e) => {
          setProblem("");
          setModels([]);
          setDraft({ ...draft, [key]: e.target.value });
        }}
      />
    </label>
  );
  return (
    <Modal label={title} className="wc-confirm pj-action st-dialog" dismissable={false} close={close}>
      <form onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>{title}</h2>
          <p>
            {saved
              ? t("The model answers a short message before it is saved.")
              : t(
                  "Writes thread titles, commit messages and other short texts without starting an agent. The model answers a short message before it is saved. The key is kept in this computer's credential store.",
                )}
          </p>
        </div>
        <div className="pj-picker-body">
          {!saved && (
            <>
              <div className="st-field">
                <span className="pj-picker-label">{t("Service")}</span>
                <Select
                  label={t("Service")}
                  value={service}
                  options={[
                    ["openai", "OpenAI"],
                    ["anthropic", "Anthropic"],
                    ["openrouter", "OpenRouter"],
                    ["custom", t("Custom (OpenAI-compatible)")],
                  ]}
                  onChange={(next) => {
                    choose(next);
                    // A key must not go to a service it was not typed for.
                    setDraft({ url: "", key: "", label: "" });
                    setModels([]);
                    setModel("");
                    setProblem("");
                  }}
                />
              </div>
              {custom && field("url", t("Base URL"), "http://localhost:11434/v1")}
              {field("key", custom ? t("API key (optional)") : t("API key"), "", "password")}
            </>
          )}
          <div className="st-field">
            <span className="pj-picker-label">{t("Model")}</span>
            <div className="text-api-model">
              <SuggestInput
                type="text"
                label={t("Model")}
                value={model}
                suggestions={models}
                maxLength={200}
                placeholder={t("Model ID")}
                onValue={(next) => {
                  setProblem("");
                  setModel(next);
                }}
              />
              <button type="button" className="pref-action" aria-disabled={!!busy} onClick={showModels}>
                {busy === "models" && <LoaderCircle className="spin" />}
                {t("Show models")}
              </button>
            </div>
          </div>
          {custom && !saved && field("label", t("Label (optional)"), t("The address's host name"))}
          {problem && <p role="alert">{problem}</p>}
        </div>
        <DialogActions>
          <DialogButton onClick={close}>{t("Cancel")}</DialogButton>
          <DialogButton type="submit" variant="primary" aria-disabled={!!busy}>
            {busy === "saving" ? t("Checking…") : saved ? t("Save") : t("Add generator")}
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}

function GeneratorModels({ api, close }: { api: TextApi; close: () => void }) {
  const [query, setQuery] = useState("");
  const [attempt, retry] = useState(0);
  const [models, setModels] = useState<string[]>();
  const [failure, setFailure] = useState("");
  useEffect(() => {
    let active = true;
    setFailure("");
    setModels(undefined);
    call("textApiModels", api.id).then(
      (result) => active && setModels(result),
      (error) => active && setFailure(message(error)),
    );
    return () => {
      active = false;
    };
  }, [api.id, attempt]);
  const title = t("Models for {name}", { name: api.label });
  const shown = models?.filter((model) => model.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Modal label={title} className="wc-confirm pj-action st-dialog" close={close}>
      <div className="wc-confirm-copy">
        <h2>{title}</h2>
      </div>
      <div className="pj-picker-body">
        <TextField
          type="search"
          aria-label={t("Search models")}
          placeholder={t("Search models")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {failure ? (
          <p role="alert">{failure}</p>
        ) : !shown ? (
          <p role="status">{t("Loading models…")}</p>
        ) : shown.length ? (
          <ul className="provider-generator-models">
            {shown.map((model) => (
              <li key={model} aria-current={model === api.model}>
                {model}
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">{t("No models found")}</p>
        )}
      </div>
      <DialogActions>
        <DialogButton disabled={!models && !failure} onClick={() => retry(attempt + 1)}>
          {t("Refresh")}
        </DialogButton>
        <DialogButton variant="primary" onClick={close}>
          {t("Done")}
        </DialogButton>
      </DialogActions>
    </Modal>
  );
}

export function TextApis() {
  const policy = usePolicy();
  const [apis, setApis] = useState<TextApi[]>();
  const [browsing, browse] = useState<TextApi>();
  const [editing, edit] = useState<TextApi | "new">();
  const [removing, remove] = useState<TextApi>();
  const [failure, setFailure] = useState("");
  /** What the last test of each generator said. */
  const [tests, setTests] = useState<Record<string, string>>({});
  const off = !!policy?.limits.providers;
  useEffect(() => {
    if (off) return;
    let active = true;
    call("textApis").then(
      (found) => active && setApis(found),
      (error) => active && setFailure(message(error)),
    );
    return () => {
      active = false;
    };
  }, [off]);
  async function test({ id }: TextApi) {
    const say = (text: string) => setTests((now) => ({ ...now, [id]: text }));
    say(t("Checking…"));
    await call("testTextApi", id).then(
      () => say(t("Works")),
      (error) => say(message(error)),
    );
  }
  if (off) return null;
  return (
    <>
      <Group
        title={t("Text generators")}
        description={t(
          "Model APIs that write thread titles, commit messages, and other short text without starting a coding agent.",
        )}
        action={
          <Button id="pref-text-api-add" size="xs" variant="outline" onClick={() => edit("new")}>
            <Plus />
            {t("Add generator")}
          </Button>
        }
      >
        {apis?.length === 0 && <Row id="text-api-empty" title={t("No text generators yet")} />}
        {apis?.map((api) => (
          <Row
            key={api.id}
            id={api.id}
            title={api.label}
            description={api.model + (tests[api.id] ? " · " + tests[api.id] : "")}
          >
            <button className="pref-action" onClick={() => browse(api)}>
              {t("Show models")}
            </button>
            <button className="pref-action" onClick={() => void test(api)}>
              <FlaskConical />
              {t("Test")}
            </button>
            <button
              data-tip
              aria-label={t("Change the model of {name}", { name: api.label })}
              onClick={() => edit(api)}
            >
              <Pencil />
            </button>
            <button
              data-tip
              aria-label={t("Remove {name}", { name: api.label })}
              onClick={() => remove(api)}
            >
              <Trash2 />
            </button>
          </Row>
        ))}
      </Group>
      {failure && <p role="alert">{failure}</p>}
      {browsing && <GeneratorModels api={browsing} close={() => browse(undefined)} />}
      {editing && (
        <TextApiDialog
          saved={editing === "new" ? undefined : editing}
          done={(found) => {
            setApis(found);
            setTests({});
          }}
          close={() => edit(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          dialog={{
            title: t("Remove {name}?", { name: removing.label }),
            description: t(
              "Its saved key is deleted. Where it was chosen, the thread's provider writes the texts again.",
            ),
            confirmLabel: t("Remove generator"),
            destructive: true,
            onConfirm: async () => setApis(await call("removeTextApi", removing.id)),
          }}
          close={() => remove(undefined)}
        />
      )}
    </>
  );
}
