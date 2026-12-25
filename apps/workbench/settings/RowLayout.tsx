// Moving items between the lines follows T3 Code's SidebarRowLayoutRow. See licenses/t3code.txt.
import { useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { GripVertical, Plus } from "lucide-react";
import {
  canAddSpacer,
  completeRowLayout,
  moveRowItem,
  rowItems,
  rowLineNames,
  rowLines,
  type RowLayout,
  type RowLine,
  type RowPlace,
} from "../../../packages/preferences/rowLayout";
import { t } from "../i18n";

const samePlace = (a: RowPlace | undefined, line: RowLine, index: number) =>
  a?.line === line && a.index === index;

export function RowLayoutEditor({
  layout: saved,
  save,
}: {
  layout: RowLayout;
  save: (layout: RowLayout) => void;
}) {
  const layout = completeRowLayout(saved);
  const [dragged, drag] = useState<RowPlace>();
  const [target, aim] = useState<RowPlace>();
  const [announcement, announce] = useState("");
  const lines = useRef<HTMLDivElement>(null);
  const moved = useRef<RowPlace>(undefined);
  // A moved item is a new element in its new line, so the focus has to follow it.
  useLayoutEffect(() => {
    if (!moved.current) return;
    const { line, index } = moved.current;
    moved.current = undefined;
    const items = lines.current!.querySelectorAll<HTMLElement>(`[data-line="${line}"] [data-item]`);
    (items[index] ?? items[index - 1])?.focus();
  });

  /** Where a drop at the pointer puts the item: before the first one whose middle is past it. */
  function placeAt(e: DragEvent<HTMLElement>, line: RowLine): RowPlace {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-item]")];
    const index = items.findIndex((item) => {
      const box = item.getBoundingClientRect();
      return e.clientY < box.top || (e.clientY <= box.bottom && e.clientX < box.left + box.width / 2);
    });
    return { line, index: index < 0 ? items.length : index };
  }
  function endDrag() {
    drag(undefined);
    aim(undefined);
  }
  function moveByKey(e: KeyboardEvent, from: RowPlace) {
    const sideways = { ArrowLeft: -1, ArrowRight: 2 }[e.key];
    const across = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!sideways && !across) return;
    e.preventDefault();
    const line = across ? rowLines[rowLines.indexOf(from.line) + across] : from.line;
    if (!line) return;
    const to = { line, index: Math.min(from.index + (sideways ?? 0), layout[line].length) };
    if (to.index < 0 || (sideways === 2 && from.index === layout[line].length - 1)) return;
    const item = layout[from.line][from.index];
    const next = moveRowItem(layout, from, to);
    if (next === layout) return;
    const gone = item === "spacer" && line === "hidden";
    const index = sideways === 2 ? from.index + 1 : to.index;
    moved.current = gone ? from : { line, index };
    const name = t(rowItems[item]);
    announce(
      gone
        ? t("{item} removed.", { item: name })
        : t("{item} moved to {line}, position {n} of {count}.", {
            item: name,
            line: t(rowLineNames[line]),
            n: index + 1,
            count: next[line].length,
          }),
    );
    save(next);
  }
  return (
    <div className="pref-rows" ref={lines}>
      <div className="pref-hidden" aria-live="polite">
        {announcement}
      </div>
      {rowLines.map((line) => {
        const refuses =
          line === "hidden" && !!dragged && layout[dragged.line][dragged.index] === "title";
        return (
          <div
            key={line}
            role="group"
            aria-label={t(rowLineNames[line])}
            data-line={line}
            data-over={target?.line === line}
            onDragOver={(e) => {
              if (!dragged || refuses) return;
              e.preventDefault();
              const next = placeAt(e, line);
              if (!samePlace(target, line, next.index)) aim(next);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) aim(undefined);
            }}
            onDrop={(e) => {
              if (!dragged || refuses) return;
              e.preventDefault();
              save(moveRowItem(layout, dragged, placeAt(e, line)));
              endDrag();
            }}
          >
            <small>{t(rowLineNames[line])}</small>
            <div>
              {layout[line].map((item, index) => (
                <button
                  key={item + index}
                  data-item={item}
                  data-before={samePlace(target, line, index) || undefined}
                  data-after={
                    (index === layout[line].length - 1 && samePlace(target, line, index + 1)) ||
                    undefined
                  }
                  data-dragged={samePlace(dragged, line, index) || undefined}
                  aria-label={t("Move {item}", { item: t(rowItems[item]) })}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", t(rowItems[item]));
                    drag({ line, index });
                  }}
                  onDragEnd={endDrag}
                  onKeyDown={(e) => moveByKey(e, { line, index })}
                >
                  {item !== "spacer" && <GripVertical />}
                  {t(rowItems[item])}
                </button>
              ))}
              {line === "hidden" && !layout.hidden.length && (
                <small>{t("Drop an item here to hide it.")}</small>
              )}
            </div>
          </div>
        );
      })}
      <button
        className="pref-action"
        disabled={!canAddSpacer(layout)}
        onClick={() => save({ ...layout, bottom: [...layout.bottom, "spacer"] })}
      >
        <Plus />
        {t("Add space")}
      </button>
    </div>
  );
}
