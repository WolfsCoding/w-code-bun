// Follows W Code's keybindingConditions, which adapts T3 Code's when expression builder.
import type { ReactNode } from "react";
import { Minus, Plus } from "@w-code/icons";
import { t } from "../i18n";
import { conditions } from "@w-code/preferences/keymap";
import { parseWhen, whenText, type When } from "@w-code/preferences/when";
import { Popover } from "../ui/popover";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";

const known = Object.keys(conditions);
const isKnown = (name: string): name is keyof typeof conditions => Object.hasOwn(conditions, name);
const names = (text: string) => text.match(/[A-Za-z_][\w.-]*/g) ?? [];
export const validWhen = (text: string) => !text.trim() || (text.length <= 256 && !!parseWhen(text));

const condition = (): When => ({ type: "identifier", name: "terminalFocus" });
const group = (type: "and" | "or"): When => ({
  type,
  left: condition(),
  right: { type: "not", node: { type: "identifier", name: "inputFocus" } },
});
const combine = (type: "and" | "or", nodes: When[]) =>
  nodes.reduce((left, right) => ({ type, left, right }));
const flatten = (node: When, type: "and" | "or"): When[] =>
  node.type === type ? [...flatten(node.left, type), ...flatten(node.right, type)] : [node];

function AddButtons({ add, type = "or" }: { add: (node: When) => void; type?: "and" | "or" }) {
  return (
    <>
      <button type="button" onClick={() => add(condition())}>
        <Plus /> {t("Condition")}
      </button>
      <button type="button" onClick={() => add(group(type))}>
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
    children = isKnown(name) && <p>{t(conditions[name])}</p>;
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
            ["and", t("All of these")],
            ["or", t("Any of these")],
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
        <button
          type="button"
          aria-pressed={node.type === "not"}
          aria-label={t("Not")}
          data-tip={t("Apply when this does not hold")}
          onClick={() => update(node.type === "not" ? node.node : { type: "not", node })}
        >
          {t("Not")}
        </button>
        {line}
        {remove && (
          <button
            type="button"
            className="key-remove"
            data-tip
            aria-label={t("Remove condition")}
            onClick={remove}
          >
            <Minus />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

export function WhenEditor({
  anchor,
  value,
  change,
  close,
}: {
  anchor: HTMLElement;
  value: string;
  change: (value: string) => void;
  close: () => void;
}) {
  const node = parseWhen(value);
  const valid = validWhen(value);
  const unknown = [...new Set(names(value))].filter(
    (name) => !isKnown(name) && name !== "true" && name !== "false",
  );
  const add = (next: When) => change(whenText(node ? { type: "and", left: node, right: next } : next));
  return (
    <Popover anchor={anchor} align="start" label={t("When")} className="key-when-editor" onClose={close}>
      <div className="key-line">
        <strong>{t("When")}</strong>
        {valid && <AddButtons add={add} />}
      </div>
      <TextField
        code
        aria-label={t("When expression")}
        aria-invalid={!valid}
        placeholder={t("Always")}
        spellCheck={false}
        autoComplete="off"
        value={value}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || !valid) return;
          e.preventDefault();
          close();
        }}
      />
      {!valid && (
        <p role="alert">
          {t("Use conditions with !, &&, || and parentheses. Limit the expression to 256 characters.")}
        </p>
      )}
      {valid && unknown.length > 0 && (
        <p role="status">
          {t("Unknown conditions never hold: {names}.", { names: unknown.join(", ") })}
        </p>
      )}
      {node && valid && (
        <Node node={node} update={(next) => change(whenText(next))} remove={() => change("")} />
      )}
    </Popover>
  );
}
