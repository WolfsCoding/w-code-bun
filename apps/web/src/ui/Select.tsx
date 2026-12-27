import {
  Fragment,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Check, ChevronDown } from "@w-code/icons";
import { lower } from "../palette/match";
import { Popover } from "./popover";
import { TextField } from "./TextField";
import "./ui.css";

const TYPING_WINDOW = 500;
const PAGE = 10;

/** An icon, when given, shows before the label in the list and on the trigger. */
type Option<Value> = readonly [
  value: Value,
  label: string,
  icon?: ReactNode,
  extra?: { heading?: string; detail?: string },
];
type List = {
  id: string;
  anchor: HTMLElement;
  label: string;
  options: readonly Option<string>[];
  value?: string;
  hideIndicator?: boolean;
  align?: "start" | "end";
  index: number;
  move: (index: number) => void;
  pick: (index: number) => void;
  close: () => void;
};

// Focus stays on the trigger, which names the active option with aria-activedescendant.
function Options({
  id,
  anchor,
  label,
  options,
  value,
  index,
  move,
  pick,
  close,
  hideIndicator,
  align,
}: List) {
  useLayoutEffect(() => {
    document.getElementById(id + index)?.scrollIntoView({ block: "nearest" });
  }, [id, index]);
  return (
    <Popover
      id={id}
      anchor={anchor}
      align={align ?? "start"}
      role="listbox"
      label={label}
      className="wc-options-list"
      initialFocus="none"
      onClose={close}
    >
      {options.map(([key, text, icon, extra], i) => (
        <Fragment key={key}>
          {extra?.heading && <div className="wc-option-heading">{extra.heading}</div>}
          <div
            id={id + i}
            role="option"
            aria-selected={key === value}
            data-active={i === index || undefined}
            data-value={key}
            onPointerMove={() => i !== index && move(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              // A wrapping label would pass the click on to the trigger.
              e.preventDefault();
              e.stopPropagation();
              pick(i);
            }}
          >
            {!hideIndicator && (key === value ? <Check /> : <span className="wc-check-space" />)}
            {icon}
            <span>{text}</span>
            {extra?.detail && <small className="wc-option-detail">{extra.detail}</small>}
          </div>
        </Fragment>
      ))}
    </Popover>
  );
}

function step(key: string, index: number, count: number) {
  const last = count - 1;
  switch (key) {
    case "ArrowDown":
      return Math.min(last, index + 1);
    case "ArrowUp":
      return Math.max(0, index - 1);
    case "PageDown":
      return Math.min(last, index + PAGE);
    case "PageUp":
      return Math.max(0, index - PAGE);
    case "Home":
      return 0;
    case "End":
      return last;
  }
}

export function Select<Value extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  className = "",
  shown,
  hideIndicator,
  align,
}: {
  label: string;
  value: Value;
  hideIndicator?: boolean;
  align?: "start" | "end";
  /** What the trigger says in place of the selected option's label. */
  shown?: string;
  options: readonly Option<Value>[];
  onChange: (value: Value) => void;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  const [anchor, open] = useState<HTMLButtonElement | null>(null);
  const [index, move] = useState(0);
  const typed = useRef({ text: "", at: -TYPING_WINDOW });
  const selected = options.findIndex(([key]) => key === value);
  function show(trigger: HTMLButtonElement) {
    typed.current.text = "";
    move(Math.max(0, selected));
    open(trigger);
  }
  function pick(i: number) {
    open(null);
    const next = options[i]?.[0];
    if (next !== undefined && next !== value) onChange(next);
  }
  function search(key: string, at: number) {
    const recent = at - typed.current.at < TYPING_WINDOW;
    const text = (recent ? typed.current.text : "") + key.toLowerCase();
    typed.current = { text, at };
    const from = anchor ? index : Math.max(0, selected);
    // One key typed over and over steps through the options that start with it.
    const cycling = new Set(text).size === 1;
    const query = cycling ? text[0] : text;
    for (let i = cycling ? 1 : 0; i <= options.length; i++) {
      const at = (from + i) % options.length;
      if (options[at]?.[1].trim().toLowerCase().startsWith(query)) return move(at);
    }
  }
  function keys(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey) return;
    const next = step(e.key, index, options.length);
    const typing = e.key === " " && e.timeStamp - typed.current.at < TYPING_WINDOW;
    if (e.key.length === 1 && !e.altKey && (e.key !== " " || typing)) {
      if (!anchor) show(e.currentTarget);
      search(e.key, e.timeStamp);
    } else if (!anchor) {
      if (!/^(ArrowDown|ArrowUp|Enter| )$/.test(e.key)) return;
      show(e.currentTarget);
    } else if (e.key === "Escape") open(null);
    else if (e.key === "Tab") return pick(index);
    else if (e.key === "Enter" || e.key === " " || (e.altKey && e.key === "ArrowUp")) pick(index);
    else if (next !== undefined) move(next);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  return (
    <>
      <button
        type="button"
        role="combobox"
        className={"wc-select " + className}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={!!anchor}
        aria-controls={anchor ? id : undefined}
        aria-activedescendant={anchor ? id + index : undefined}
        disabled={disabled}
        value={value}
        onKeyDown={keys}
        onClick={(e) => (anchor ? open(null) : show(e.currentTarget))}
      >
        {options[selected]?.[2]}
        <span className="clip fill">{shown ?? options[selected]?.[1] ?? value}</span>
        <ChevronDown />
      </button>
      {anchor && (
        <Options
          {...{ id, anchor, label, options, value, index, move, pick, hideIndicator, align }}
          close={() => open(null)}
        />
      )}
    </>
  );
}

/** A text field that suggests values but accepts any. */
export function SuggestInput({
  label,
  value,
  suggestions,
  onValue,
  onKeyDown,
  onBlur,
  ...input
}: Omit<ComponentProps<typeof TextField>, "value" | "onChange" | "list"> & {
  label: string;
  value: string;
  suggestions: readonly string[];
  onValue: (value: string) => void;
}) {
  const id = useId();
  const [anchor, open] = useState<HTMLInputElement | null>(null);
  const [index, move] = useState(-1);
  const query = lower(value.trim());
  const options = (
    suggestions.includes(value) ? suggestions : suggestions.filter((item) => lower(item).includes(query))
  ).map((item) => [item, item] as const);
  const list = options.length > 0 ? anchor : null;
  function show(field: HTMLInputElement) {
    move(-1);
    open(field);
  }
  function pick(i: number) {
    onValue(options[i][0]);
    open(null);
  }
  return (
    <>
      <TextField
        {...input}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={!!list}
        aria-controls={list ? id : undefined}
        aria-activedescendant={list && index >= 0 ? id + index : undefined}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onClick={(e) => show(e.currentTarget)}
        onChange={(e) => {
          onValue(e.target.value);
          show(e.currentTarget);
        }}
        onBlur={(e) => {
          open(null);
          onBlur?.(e);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          const vertical = e.key === "ArrowDown" || e.key === "ArrowUp";
          if (vertical && !list) show(e.currentTarget);
          else if (vertical) move(step(e.key, index, options.length)!);
          else if (list && e.key === "Escape") open(null);
          else if (list && e.key === "Enter" && index >= 0) pick(index);
          else return onKeyDown?.(e);
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      {list && (
        <Options
          {...{ id, options, value, index, move, pick }}
          anchor={list}
          label={label}
          close={() => open(null)}
        />
      )}
    </>
  );
}
