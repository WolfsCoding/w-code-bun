// The same visibility picker is used on the card and in Appearance.
import { useState } from "react";
import { ChevronDown, Check } from "@w-code/icons";
import {
  defaults,
  detailLabels,
  detailIds,
  type DetailLayout,
  type DetailId,
} from "@w-code/preferences";
import { t } from "../i18n";
import { Popover } from "../ui/popover";

export type DetailOptions = { layout: DetailLayout; save: (value: DetailLayout) => void };
export function DetailPicker({ layout, save }: DetailOptions) {
  const [anchor, open] = useState<HTMLElement>();
  const count = t("{enabled} of {total} on", {
    enabled: detailIds.length - layout.hidden.length,
    total: detailIds.length,
  });
  return (
    <>
      <button
        className="pref-action"
        aria-label={t("Thread details") + ": " + count}
        aria-expanded={!!anchor}
        aria-haspopup="menu"
        onClick={(e) => open(anchor ? undefined : e.currentTarget)}
      >
        {count}
        <ChevronDown />
      </button>
      {anchor && <DetailMenu {...{ anchor, layout, save }} close={() => open(undefined)} />}
    </>
  );
}
export function DetailMenu({
  layout,
  save,
  anchor,
  close,
}: DetailOptions & { anchor: HTMLElement | { x: number; y: number }; close: () => void }) {
  return (
    <Popover
      role="menu"
      label={t("Thread details")}
      align="end"
      className="detail-options scroll"
      anchor={anchor}
      onClose={close}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const buttons = [...e.currentTarget.querySelectorAll("button")];
        buttons[
          (buttons.indexOf(document.activeElement as HTMLButtonElement) +
            (e.key === "ArrowDown" ? 1 : -1) +
            buttons.length) %
            buttons.length
        ]?.focus();
      }}
    >
      {detailIds.map((id) => {
        const checked = !layout.hidden.includes(id);
        return (
          <button
            role="menuitemcheckbox"
            key={id}
            aria-checked={checked}
            onClick={() =>
              save({
                ...layout,
                hidden: checked ? [...layout.hidden, id] : layout.hidden.filter((x) => x !== id),
              })
            }
          >
            <span>{checked && <Check />}</span>
            {t(detailLabels[id])}
          </button>
        );
      })}
      <button
        role="menuitem"
        onClick={() => {
          save(defaults.threadDetails);
          close();
        }}
      >
        {t("Reset to default")}
      </button>
    </Popover>
  );
}

export function moveDetail(layout: DetailLayout, from: DetailId, to: DetailId) {
  const order = [...layout.order];
  const at = order.indexOf(to);
  order.splice(order.indexOf(from), 1);
  order.splice(at, 0, from);
  return { ...layout, order };
}
