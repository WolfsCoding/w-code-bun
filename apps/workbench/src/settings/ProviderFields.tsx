import { useState, type ComponentProps } from "react";
import { Plus, X } from "@w-code/icons";
import { takesArgs, type AccountInput } from "@w-code/agents/accounts";
import { providerInfo, type Provider } from "@w-code/agents/providers";
import { sameValue } from "@w-code/preferences";
import { joinArgs, splitArgs } from "@w-code/preferences/shells";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { useSaveMark } from "../ui/SaveMark";
import { TextField } from "../ui/TextField";
import { Row, TextInput } from "./Controls";

export const commands: Record<Provider, string> = {
  codex: "codex",
  claude: "claude",
  antigravity: "agy",
  kiro: "kiro-cli",
  fx: "fx",
  opencode: "opencode",
  grok: "grok",
  acp: "opencode",
};
const folders: Partial<Record<Provider, string>> = {
  codex: "~/.codex",
  claude: "~/.claude",
  grok: "~/.grok",
};

function commandNote({ provider, binary, registry }: AccountInput) {
  const { name, custom } = providerInfo[provider];
  if (registry && !binary)
    return t("The ACP Registry installed it. Enter another program to run that one instead.");
  const program = t("Program to run, as a name or a full path.");
  if (custom)
    return program + " " + t("It decides itself what it asks you about, so only add one you trust.");
  return binary
    ? program + " " + t("Permission modes only hold for the real {name}.", { name })
    : program;
}

type Saved = void | Promise<unknown>;
type FieldProps = Omit<ComponentProps<typeof TextInput>, "label" | "save"> & {
  id: string;
  title: string;
  description: string;
  save: (text: string) => Saved;
};
function Field({ id, title, description, save, ...input }: FieldProps) {
  const { save: run, mark } = useSaveMark();
  return (
    <Row {...{ id, title, description, mark }}>
      <TextInput {...input} label={title} save={(text) => run(() => save(text))} />
    </Row>
  );
}

type ArgsProps = { args: string[]; save: (args: string[]) => Saved };
function Arguments({ args, save }: ArgsProps) {
  const { save: run, mark } = useSaveMark();
  const [rows, setRows] = useState(args);
  const [saved, setSaved] = useState(args);
  const filled = (list: string[]) => list.filter((arg) => arg.trim());
  if (!sameValue(saved, args)) {
    setSaved(args);
    if (!sameValue(filled(rows), args)) setRows(args);
  }
  function publish(next: string[]) {
    if (!sameValue(filled(next), args)) run(() => save(filled(next)));
  }
  return (
    <Row
      id="provider-args"
      title={t("Arguments")}
      mark={mark}
      description={t("One per row, in order. Each is passed exactly as written, so leave out quotes.")}
      below={
        rows.length > 0 && (
          <div className="provider-args">
            {rows.map((arg, i) => (
              <div key={i}>
                <TextField
                  size="sm"
                  code
                  aria-label={t("Argument {number}", { number: i + 1 })}
                  placeholder="acp"
                  autoComplete="off"
                  spellCheck={false}
                  value={arg}
                  onChange={(e) => setRows(rows.with(i, e.target.value))}
                  onBlur={() => publish(rows)}
                />
                <Button
                  size="icon-sm"
                  variant="danger"
                  data-tip
                  aria-label={t("Remove argument {number}", { number: i + 1 })}
                  onClick={() => {
                    const next = rows.toSpliced(i, 1);
                    setRows(next);
                    publish(next);
                  }}
                >
                  <X />
                </Button>
              </div>
            ))}
          </div>
        )
      }
    >
      <Button variant="outline" onClick={() => setRows([...rows, ""])}>
        <Plus />
        {t("Add argument")}
      </Button>
    </Row>
  );
}

type Props = {
  account: AccountInput;
  /** Resolves once it is saved, where a change is saved at once. */
  change: (patch: Partial<AccountInput>) => Saved;
  /** Returns why the change cannot be saved. */
  check?: (patch: Partial<AccountInput>) => string | undefined;
};
/** How the CLI of an account starts, after T3 Code's ProviderSettingsForm. */
export function ProviderFields({ account, change, check }: Props) {
  const { id, provider, binary, home, args, registry } = account;
  const { homeVariable, name, custom } = providerInfo[provider];
  const first = id === provider;
  return (
    <>
      <Field
        id="provider-binary"
        title={t("Command")}
        description={commandNote(account)}
        value={binary}
        placeholder={
          registry
            ? t("Registry default")
            : custom
              ? t("e.g. {example}", { example: commands[provider] })
              : commands[provider]
        }
        check={(binary) => check?.({ binary })}
        save={(binary) => change({ binary })}
      />
      {homeVariable && (
        <Field
          id="provider-home"
          title={t("Config folder")}
          description={t("Where {name} keeps its settings, sign-in and sessions. Sets {variable}.", {
            name,
            variable: homeVariable,
          })}
          value={home}
          placeholder={first ? folders[provider] : t("Own folder")}
          check={(home) => check?.({ home })}
          save={(home) => change({ home })}
        />
      )}
      {custom ? (
        <Arguments args={args} save={(args) => change({ args })} />
      ) : (
        takesArgs(provider) && (
          <Field
            id="provider-args"
            title={t("Launch arguments")}
            description={t("Extra arguments for {command}.", {
              command: provider === "codex" ? "codex app-server" : commands[provider],
            })}
            value={joinArgs(args)}
            check={(text) => {
              const args = splitArgs(text);
              return args ? check?.({ args }) : t("Close the quote.");
            }}
            save={(text) => change({ args: splitArgs(text) ?? [] })}
          />
        )
      )}
    </>
  );
}
