// Follows W Code's keybindingConditions, which adapts T3 Code's when expression builder.
import { useState, type ReactNode } from "react";
import { CircleX, Minus, Plus, TriangleAlert } from "@w-code/icons";
import { t } from "../i18n";
import { conditions } from "@w-code/preferences/keymap";
import { parseWhen, whenText, type When } from "@w-code/preferences/when";
import { Popover } from "../ui/popover";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";

const known = [
  ...new Set([
    "terminalFocus",
    "terminalOpen",
    "previewOpen",
    "composerEmpty",
    "isWeb",
    "isDesktop",
    "true",
    "false",
    ...Object.keys(conditions).sort(),
  ]),
];
const names = (text: string) => text.match(/[A-Za-z_][\w.-]*/g) ?? [];
const validWhen = (text: string) => {
  if (!text.trim()) return true;
  const parsed = text.length <= 256 && parseWhen(text);
  return !!parsed && whenText(parsed).length <= 256;
};

const condition = (): When => ({ type: "identifier", name: "terminalFocus" });
const group = (type: "and" | "or"): When => ({
  type,
  left: condition(),
  right: { type: "not", node: condition() },
});
const combine = (type: "and" | "or", nodes: When[]) =>
  nodes.reduce((left, right) => ({ type, left, right }));
const flatten = (node: When, type: "and" | "or"): When[] =>
  node.type === type ? [...flatten(node.left, type), ...flatten(node.right, type)] : [node];

function AddButtons({
  add,
  type = "or",
  disabled,
}: {
  add: (node: When) => void;
  type?: "and" | "or";
  disabled?: boolean;
}) {
  return (
    <>
      <button type="button" disabled={disabled} onClick={() => add(condition())}>
        <Plus /> {t("Condition")}
      </button>
      <button type="button" disabled={disabled} onClick={() => add(group(type))}>
        <Plus /> {t("Group")}
      </button>
    </>
  );
}

function Node({
  node,
  update,
  remove,
}: {
  node: When;
  update: (next: When) => void;
  remove?: () => void;
}) {
  const inner = node.type === "not" ? node.node : node;
  let line: ReactNode;
  let children: ReactNode;
  if (inner.type === "identifier") {
    const { name } = inner;
    const list = known.includes(name) ? known : [name, ...known];
    line = (
      <Select
        label={t("Condition")}
        value={name}
        options={list.map((item) => [item, item] as const)}
        onChange={(next) => {
          const value: When = { type: "identifier", name: next };
          update(node.type === "not" ? { type: "not", node: value } : value);
        }}
      />
    );
    if (!known.includes(name)) children = <Unknown names={[name]} />;
  } else if (node.type === "not")
    children = <Node node={node.node} update={(next) => update({ type: "not", node: next })} />;
  else if (node.type !== "identifier") {
    const { type } = node;
    const nodes = flatten(node, type);
    line = (
      <>
        <Select
          label={t("Operator")}
          value={type}
          options={[
            ["and", t("and")],
            ["or", t("or")],
          ]}
          onChange={(next) => update(combine(next, nodes))}
        />
        <AddButtons
          add={(next) => update(combine(type, [...nodes, next]))}
          type={type === "and" ? "or" : "and"}
        />
      </>
    );
    children = nodes.map((child, index) => (
      <Node
        key={index}
        node={child}
        update={(next) => update(combine(type, nodes.with(index, next)))}
        remove={() => update(combine(type, nodes.toSpliced(index, 1)))}
      />
    ));
  }
  return (
    <div className="key-node">
      <div className="key-line">
        {(node.type === "not" || inner.type === "identifier") && (
          <button
            type="button"
            aria-pressed={node.type === "not"}
            aria-label={
              inner.type === "identifier"
                ? t("Negate {condition}", { condition: inner.name })
                : t("Negate group")
            }
            data-tip={t("Apply when this does not hold")}
            onClick={() => update(node.type === "not" ? node.node : { type: "not", node })}
          >
            {t("Not")}
          </button>
        )}
        {line}
        {inner.type === "identifier" && children}
        {remove && (
          <button
            type="button"
            className="key-remove"
            data-tip
            aria-label={
              inner.type === "identifier" ? t("Remove condition") : t("Remove group and its conditions")
            }
            onClick={remove}
          >
            <Minus />
          </button>
        )}
      </div>
      {inner.type !== "identifier" && children}
    </div>
  );
}

function Unknown({ names }: { names: string[] }) {
  const label =
    names.length === 1
      ? t("Unknown condition: {condition}", { condition: names[0] })
      : t("Unknown conditions: {conditions}", { conditions: names.join(", ") });
  return (
    <span
      tabIndex={0}
      role="img"
      className="key-warning"
      aria-label={label}
      data-tip={
        label +
        ". " +
        t(
          "W Code does not recognize this condition yet. It can still be saved, but it may not match unless the runtime provides it.",
        )
      }
    >
      <TriangleAlert />
    </span>
  );
}

export function WhenEditor({
  anchor,
  value,
  change,
  validity,
  close,
}: {
  anchor: HTMLElement;
  value: string;
  change: (value: string) => void;
  validity: (valid: boolean) => void;
  close: () => void;
}) {
  const node = parseWhen(value);
  const [draft, setDraft] = useState(value);
  const valid = validWhen(draft);
  const unknown = [...new Set(names(value))].filter((name) => !known.includes(name));
  function edit(text: string) {
    setDraft(text);
    const ok = validWhen(text);
    validity(ok);
    if (ok) {
      const parsed = parseWhen(text);
      change(parsed ? whenText(parsed) : "");
    }
  }
  const add = (next: When) => edit(whenText(node ? { type: "and", left: node, right: next } : next));
  return (
    <Popover anchor={anchor} align="start" label={t("When")} className="key-when-editor" onClose={close}>
      <div className="key-line">
        <strong>{t("When")}</strong>
        <AddButtons add={add} disabled={!valid} />
      </div>
      <div className="key-expression">
        <TextField
          code
          size="sm"
          aria-label={t("When expression")}
          aria-invalid={!valid}
          placeholder={t("Always")}
          spellCheck={false}
          autoComplete="off"
          value={draft}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing || !valid) return;
            e.preventDefault();
            close();
          }}
        />
        {valid && unknown.length > 0 && <Unknown names={unknown} />}
      </div>
      {!valid && (
        <p role="alert">
          <CircleX />{" "}
          {draft.length > 256
            ? t("Limit the expression to 256 characters.")
            : t("Use variables with !, &&, ||, and parentheses.")}
        </p>
      )}
      <div className="key-builder">
        <div inert={!valid}>
          {node ? (
            <Node node={node} update={(next) => edit(whenText(next))} remove={() => edit("")} />
          ) : (
            <div className="key-line key-empty">
              <AddButtons add={add} />
            </div>
          )}
        </div>
        {!valid && (
          <div className="key-invalid">
            {t("Fix the expression above to continue editing visually.")}
          </div>
        )}
      </div>
    </Popover>
  );
}
