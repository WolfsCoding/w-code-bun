import {
  Fragment,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, Columns2, Search } from "@w-code/icons";
import type { Destination } from "@w-code/editor/goto";
import { Button } from "./Button";
import { ActionMenu, type MenuItem } from "./popover";
import { shortcutText } from "./shortcut";
import "./dialogs.css";

export { ActionMenu, Popover, type MenuItem } from "./popover";

export type Action = [label: string, action: () => void, hint?: string, icon?: ReactNode];
export type Dialog = {
  title: string;
  /** Shown in the empty input instead of the title. */
  placeholder?: string;
  items: Action[];
  /** What the menu at the anchor shows instead of the items. */
  menu?: MenuItem[];
  submit?: (text: string) => void;
  resolve?: (text: string) => Destination | undefined;
  preview?: (text: string) => (() => void) | undefined;
  cancel?: () => void;
  value?: string;
  anchor?: HTMLElement;
  keyboard?: boolean;
  pick?: (query: string) => Picked;
  /** Sections of picks get a heading, and descriptions a line of their own. */
  headings?: boolean;
};
type Span = { start: number; end: number };
// Query-driven rows: Enter runs open, Ctrl or Alt+Enter runs side, and Right Arrow
// at the end of the input runs background and keeps the dialog open.
export type Pick = {
  label: string;
  description?: string;
  section?: string;
  labelMatch?: Span[];
  descriptionMatch?: Span[];
  icon?: ReactNode;
  hint?: string;
  open: () => void;
  side?: () => void;
  background?: () => void;
};
// Fast rows show at once. Pending rows replace them when they arrive.
export type Picked = { picks: Pick[]; note?: string; pending?: Promise<Picked> };
export type Confirmation = {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  secondary?: Action;
  initialFocus?: "cancel" | "confirm";
};
export type WorkbenchDialog = Dialog | Confirmation;
type Close = { close: () => void };

export function Modal({
  label,
  descriptionId,
  alert = false,
  dismissable = !alert,
  className = "",
  children,
  close,
}: Close & {
  label: string;
  descriptionId?: string;
  alert?: boolean;
  /** Whether a click outside closes it. */
  dismissable?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    node.querySelector<HTMLElement>("[data-initial-focus]")?.focus({ preventScroll: true });
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={"wc-modal " + className}
      aria-modal="true"
      role={alert ? "alertdialog" : "dialog"}
      aria-label={label}
      aria-describedby={descriptionId}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || e.target !== e.currentTarget) return;
        const box = e.currentTarget.getBoundingClientRect();
        if (
          e.clientX < box.left ||
          e.clientX > box.right ||
          e.clientY < box.top ||
          e.clientY > box.bottom
        ) {
          e.preventDefault();
          if (dismissable) close();
        }
      }}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat && !e.nativeEvent.isComposing) close();
        }
        // showModal makes the background inert. Cycle at both ends to keep
        // keyboard focus out of browser chrome as well.
        if (e.key === "Tab") {
          const node = e.currentTarget;
          const stops = Array.from(
            node.querySelectorAll<HTMLElement>(
              "button,input,textarea,select,a[href],[tabindex],[contenteditable=true]",
            ),
          ).filter(
            (el) =>
              el.tabIndex >= 0 &&
              !el.matches(":disabled") &&
              el.checkVisibility({ visibilityProperty: true }) &&
              !el.closest("[inert]"),
          );
          const first = stops[0] ?? node;
          const last = stops.at(-1) ?? node;
          if (
            document.activeElement === node ||
            document.activeElement === (e.shiftKey ? first : last)
          ) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
          }
        }
      }}
    >
      {children}
    </dialog>
  );
}

/** The row at the bottom of a dialog. Its buttons are DialogButtons. */
export const DialogActions = ({ busy, children }: { busy?: boolean; children: ReactNode }) => (
  <div className="wc-confirm-actions" aria-busy={busy}>
    {children}
  </div>
);
export const DialogButton = (props: ComponentProps<typeof Button>) => (
  <Button variant="outline" size="dialog" {...props} />
);

export function ConfirmDialog({ dialog: d, close }: Close & { dialog: Confirmation }) {
  const descriptionId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // When the confirmation discards work, promote the safe alternative (e.g. save).
  // Without an alternative the cancel button keeps initial focus.
  const confirm: Action = [d.confirmLabel, d.onConfirm];
  const primary = d.destructive ? d.secondary : confirm;
  const alternative = d.destructive ? confirm : d.secondary;
  const focusPrimary = d.destructive ? d.initialFocus !== "cancel" : d.initialFocus === "confirm";
  async function choose(action: () => unknown) {
    if (busy) return;
    try {
      // Keep the editor inert during a save so newer edits cannot be lost on close.
      const result = action();
      if (result instanceof Promise) {
        setBusy(true);
        setError("");
        await result;
      }
      close();
    } catch (reason) {
      setBusy(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  return (
    <Modal
      alert
      className="wc-confirm"
      label={d.title}
      descriptionId={descriptionId}
      close={() => !busy && close()}
    >
      <div className="wc-confirm-copy">
        <h2>{d.title}</h2>
        <p id={descriptionId}>{d.description}</p>
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="wc-confirm-actions" aria-busy={busy}>
        <button type="button" aria-disabled={busy} onClick={() => !busy && close()}>
          {d.cancelLabel ?? "Cancel"}
        </button>
        {alternative && (
          <button
            type="button"
            aria-disabled={busy}
            className={d.destructive && !primary ? "wc-danger" : undefined}
            onClick={() => choose(alternative[1])}
          >
            {alternative[0]}
          </button>
        )}
        {primary && (
          <button
            type="button"
            aria-disabled={busy}
            className="wc-primary"
            data-initial-focus={focusPrimary || undefined}
            onClick={() => choose(primary[1])}
          >
            {primary[0]}
          </button>
        )}
      </div>
    </Modal>
  );
}

const shownHint = (hint?: string) =>
  hint && (hint.includes("+") ? <kbd>{shortcutText(hint)}</kbd> : <small>{hint}</small>);

export function marked(text: string, spans: Span[] = []) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const { start, end } of spans) {
    parts.push(text.slice(at, start), <mark key={start}>{text.slice(start, end)}</mark>);
    at = end;
  }
  parts.push(text.slice(at));
  return parts;
}

function CommandPalette({ dialog: d, close }: Close & { dialog: Dialog }) {
  const [query, setQuery] = useState(d.value ?? "");
  const [index, highlight] = useState(0);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = d.items.filter(([label]) => label.toLowerCase().includes(query.trim().toLowerCase()));
  const [picked, setPicked] = useState<Picked>({ picks: [] });
  const picks = picked.picks;
  const size = d.pick ? picks.length : list.length;
  const active = index < size ? listId + "-" + index : undefined;
  useLayoutEffect(() => {
    if (!d.pick) return;
    let live = true;
    function show(result: Picked) {
      if (!live) return;
      setPicked(result);
      void result.pending?.then(show);
    }
    show(d.pick(query));
    return () => {
      live = false;
    };
  }, [d.pick, query]);
  const hasList = !!d.items.length || !d.submit;
  const destination = d.resolve?.(query);
  useLayoutEffect(() => d.preview?.(query), [d.preview, query]);
  useLayoutEffect(() => {
    input.current?.select();
  }, []);
  useLayoutEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: "nearest" });
  }, [active, query]);
  function select(action: () => void) {
    // Restore focus before an action opens another layer or targets the editor.
    flushSync(close);
    action();
  }
  function submit() {
    if (d.pick) {
      if (picks[index]) select(picks[index].open);
      return;
    }
    if (d.resolve && !destination?.target) return;
    if (d.submit && query.trim()) select(() => d.submit!(query.trim()));
    else if (list[index]) select(list[index][1]);
  }
  return (
    <Modal
      className={
        d.preview
          ? "wc-palette wc-location"
          : d.headings
            ? "wc-palette wc-headed"
            : d.pick
              ? "wc-palette wc-location wc-files"
              : "wc-palette"
      }
      label={d.title}
      close={() => {
        flushSync(close);
        d.cancel?.();
      }}
    >
      <div className="wc-command-input">
        <Search />
        {d.preview && <span aria-hidden="true">{query.startsWith("::") ? "" : ":"}</span>}
        <input
          ref={input}
          aria-label={d.title}
          placeholder={d.preview ? undefined : (d.placeholder ?? d.title)}
          autoComplete="off"
          spellCheck={false}
          role={hasList ? "combobox" : undefined}
          aria-autocomplete={hasList ? "list" : undefined}
          aria-controls={hasList ? listId : undefined}
          aria-expanded={hasList || undefined}
          aria-activedescendant={active}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            highlight(0);
          }}
          onKeyDown={(e) => {
            const pick =
              d.pick && !e.nativeEvent.isComposing && !e.shiftKey && !e.metaKey && picks[index];
            if (pick && e.key === "Enter" && e.ctrlKey !== e.altKey) {
              e.preventDefault();
              if (pick.side && !e.repeat) select(pick.side);
              return;
            }
            const input = e.currentTarget;
            const atEnd =
              input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
            if (pick && e.key === "ArrowRight" && !e.ctrlKey && !e.altKey && atEnd && pick.background) {
              e.preventDefault();
              pick.background();
              return;
            }
            if (
              e.nativeEvent.isComposing ||
              e.nativeEvent.keyCode === 229 ||
              e.altKey ||
              e.ctrlKey ||
              e.metaKey ||
              e.shiftKey
            )
              return;
            if (e.key === "Enter") {
              e.preventDefault();
              if (e.repeat) return;
              submit();
            }
            if (!size) return;
            let next;
            switch (e.key) {
              case "ArrowUp":
                next = (index + size - 1) % size;
                break;
              case "ArrowDown":
                next = (index + 1) % size;
                break;
              case "Home":
                next = 0;
                break;
              case "End":
                next = size - 1;
                break;
              default:
                return;
            }
            e.preventDefault();
            highlight(next);
          }}
        />
      </div>
      {hasList && (
        <div role="listbox" id={listId} aria-label={d.title} className="wc-results scroll" tabIndex={-1}>
          {list.map(([name, fn, hint, icon], i) => (
            <div
              key={name + i}
              id={listId + "-" + i}
              role="option"
              aria-selected={index === i}
              onPointerMove={(e) => {
                if (e.pointerType === "mouse") highlight(i);
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => select(fn)}
            >
              {icon}
              <span className="clip">{name}</span>
              {shownHint(hint)}
            </div>
          ))}
          {picks.map((pick, i) => (
            <Fragment key={pick.section + pick.label + pick.description + i}>
              {d.headings && pick.section && (
                <div className="wc-heading" role="presentation">
                  {pick.section}
                </div>
              )}
              <div
                id={listId + "-" + i}
                role="option"
                aria-selected={index === i}
                className="wc-pick-row"
                onPointerMove={(e) => {
                  if (e.pointerType === "mouse") highlight(i);
                }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => select(pick.open)}
              >
                {pick.icon}
                <span className="clip">
                  <span>{marked(pick.label, pick.labelMatch)}</span>
                  {pick.description && <small>{marked(pick.description, pick.descriptionMatch)}</small>}
                </span>
                {shownHint(pick.hint)}
                {!d.headings && pick.section && (
                  <small className="wc-pick-section">{pick.section}</small>
                )}
                {pick.side && index === i && (
                  <button
                    type="button"
                    tabIndex={-1}
                    data-tip
                    aria-label="Open to the Side"
                    aria-keyshortcuts="Control+Enter"
                    onClick={(e) => {
                      e.stopPropagation();
                      select(pick.side!);
                    }}
                  >
                    <Columns2 />
                  </button>
                )}
              </div>
            </Fragment>
          ))}
        </div>
      )}
      {hasList && !size && (
        <div role="status">
          {d.headings && picked.pending
            ? "Searching…"
            : d.pick && !d.headings
              ? "No matching results"
              : "No results found"}
        </div>
      )}
      {picked.note && <div role="status">{picked.note}</div>}
      {destination && (
        <div role="status">
          <button
            type="button"
            tabIndex={-1}
            aria-disabled={!destination.target}
            onMouseDown={(e) => e.preventDefault()}
            onClick={submit}
          >
            {destination.hint}
          </button>
        </div>
      )}
      <div className="wc-command-help">
        {(hasList || d.preview) && (
          <span>
            <kbd>
              <ArrowUp />
            </kbd>
            <kbd>
              <ArrowDown />
            </kbd>{" "}
            Navigate
          </span>
        )}
        <span>
          <kbd>Enter</kbd> {d.submit && !d.preview ? "Submit" : "Select"}
        </span>
        <span>
          <kbd>Esc</kbd> Close
        </span>
      </div>
    </Modal>
  );
}

export function Palette({ dialog, close }: Close & { dialog: WorkbenchDialog }) {
  if ("onConfirm" in dialog) return <ConfirmDialog dialog={dialog} close={close} />;
  if (dialog.anchor)
    return (
      <ActionMenu
        label={dialog.title}
        anchor={dialog.anchor}
        align="end"
        items={dialog.menu ?? dialog.items}
        keyboard={dialog.keyboard}
        onClose={close}
      />
    );
  return <CommandPalette key={dialog.title} dialog={dialog} close={close} />;
}
