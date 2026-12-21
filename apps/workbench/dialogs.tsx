import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, Search } from "lucide-react";
import type { Destination } from "../../packages/editor/goto";
import { ActionMenu } from "./popover";
import "./dialogs.css";

export { ActionMenu, Popover, type MenuItem } from "./popover";

export type Action = [label: string, action: () => void, hint?: string];
export type Dialog = {
  title: string;
  /** Shown in the empty input instead of the title. */
  placeholder?: string;
  items: Action[];
  submit?: (text: string) => void;
  resolve?: (text: string) => Destination | undefined;
  preview?: (text: string) => (() => void) | undefined;
  cancel?: () => void;
  value?: string;
  anchor?: HTMLElement;
  keyboard?: boolean;
};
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
  className = "",
  children,
  close,
}: Close & {
  label: string;
  descriptionId?: string;
  alert?: boolean;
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
          if (!alert) close();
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

function CommandPalette({ dialog: d, close }: Close & { dialog: Dialog }) {
  const [query, setQuery] = useState(d.value ?? "");
  const [index, highlight] = useState(0);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = d.items.filter(([label]) => label.toLowerCase().includes(query.trim().toLowerCase()));
  const active = list[index] ? listId + "-" + index : undefined;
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
    if (d.resolve && !destination?.target) return;
    if (d.submit && query.trim()) select(() => d.submit!(query.trim()));
    else if (list[index]) select(list[index][1]);
  }
  return (
    <Modal
      className={d.preview ? "wc-palette wc-location" : "wc-palette"}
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
            if (!list.length) return;
            let next;
            switch (e.key) {
              case "ArrowUp":
                next = (index + list.length - 1) % list.length;
                break;
              case "ArrowDown":
                next = (index + 1) % list.length;
                break;
              case "Home":
                next = 0;
                break;
              case "End":
                next = list.length - 1;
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
          {list.map(([name, fn, hint], i) => (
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
              <span className="clip">{name}</span>
              {hint &&
                (hint.includes("+") ? <kbd>{hint.replaceAll("+", " ")}</kbd> : <small>{hint}</small>)}
            </div>
          ))}
        </div>
      )}
      {hasList && !list.length && <div role="status">No results found</div>}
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
        items={dialog.items}
        keyboard={dialog.keyboard}
        onClose={close}
      />
    );
  return <CommandPalette key={dialog.title} dialog={dialog} close={close} />;
}
