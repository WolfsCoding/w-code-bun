import { Radio } from "../ui/Checkbox";
// Moving items between the lines follows T3 Code's SidebarRowLayoutRow. See licenses/t3code.txt.
import { Fragment, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Select } from "../ui/Select";
import {
  GripVertical,
  Plus,
  Folder,
  GitBranch,
  Server,
  SquareTerminal,
  Bot,
  GitPullRequest,
  Bug,
  RotateCw,
} from "@w-code/icons";
import {
  canAddSpacer,
  shownRowLines,
  type RowItem,
  completeRowLayout,
  moveRowItem,
  rowItems,
  rowLineNames,
  rowLines,
  type RowLayout,
  type RowLine,
  type RowPlace,
} from "@w-code/preferences/rowLayout";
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
      <div className="layout-bar">
        <span>{t("Layout · drag items to move them")}</span>
        <button
          className="pref-action"
          disabled={!canAddSpacer(layout)}
          onClick={() => save({ ...layout, bottom: [...layout.bottom, "spacer"] })}
        >
          <Plus />
          {t("Spacer")}
        </button>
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
                <Fragment key={item + index}>
                  <button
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
                  {(item === "title" || item === "environment" || item === "branch") && (
                    <ItemForm {...{ item, layout, save }} />
                  )}
                </Fragment>
              ))}
              {line === "hidden" && !layout.hidden.length && (
                <small>{t("Drop an item here to hide it.")}</small>
              )}
            </div>
          </div>
        );
      })}
      <small>
        {t(
          "A thread's status, such as Working or Done, shows in place of its time. With the time hidden, the status stays at the end of the top line.",
        )}
      </small>
      <span>{t("Row height")}</span>
      <div className="layout-height" role="radiogroup" aria-label={t("Row height")}>
        {[false, true].map((fixed) => (
          <label key={String(fixed)}>
            <span className="layout-sketch" data-fixed={fixed}>
              <i />
              <i />
              <i />
            </span>
            <Radio
              name="row-height"
              checked={!!layout.fixed === fixed}
              onChange={() => save(option(layout, "fixed", fixed))}
            />
            {fixed ? t("Same height") : t("Fit each thread")}
          </label>
        ))}
      </div>
    </div>
  );
}

type EditorProps = { layout: RowLayout; save: (layout: RowLayout) => void };
function option(
  layout: RowLayout,
  key: "wrapTitle" | "compactBranch" | "compactEnvironment" | "fixed",
  on: boolean,
) {
  const next = { ...layout };
  if (on) next[key] = true;
  else delete next[key];
  return next;
}
function ItemForm({ item, layout, save }: EditorProps & { item: "title" | "branch" | "environment" }) {
  const key =
    item === "title" ? "wrapTitle" : item === "branch" ? "compactBranch" : "compactEnvironment";
  return (
    <Select
      label={t("Show {item} as", { item: t(rowItems[item]) })}
      value={layout[key] ? "on" : "off"}
      options={
        item === "title"
          ? [
              ["off", t("One line")],
              ["on", t("Wrap to two lines")],
            ]
          : [
              ["off", t("Icon and name")],
              ["on", t("Icon only")],
            ]
      }
      onChange={(value) => save(option(layout, key, value === "on"))}
    />
  );
}
const examples = [
  ["Orbit", "Align toolbar controls across narrow windows", "feature/toolbar"],
  ["Website", "Fix flaky tests", "main"],
  ["Studio", "Improve terminal colors", "theme"],
  ["Docs", "Update installation guide", "docs"],
  ["Mobile", "Add keyboard navigation for search results", "search"],
];
function RowPreview({ layout }: { layout: RowLayout }) {
  const [several, setSeveral] = useState(false);
  const [width, resize] = useState(300);
  const [active, select] = useState(0);
  const [rows, shuffle] = useState(examples);
  return (
    <>
      <div className="layout-bar">
        <span>{t("Preview")}</span>
        {[false, true].map((value) => (
          <button key={String(value)} aria-pressed={several === value} onClick={() => setSeveral(value)}>
            {value ? t("Multiple environments") : t("One environment")}
          </button>
        ))}
        <button
          onClick={() =>
            shuffle(
              rows
                .map((row) => ({ row, key: Math.random() }))
                .sort((a, b) => a.key - b.key)
                .map((item) => item.row),
            )
          }
        >
          <RotateCw />
          {t("Randomize")}
        </button>
      </div>
      <div className="layout-stage scroll">
        <div style={{ width }}>
          {rows.map(([project, title, branch], index) => {
            const remote = several && index % 2;
            const items: Partial<Record<RowItem, React.ReactNode>> = {
              projectIcon: <Folder />,
              projectName: project,
              spacer: <span className="fill" />,
              title: <strong className={layout.wrapTitle ? "tb-wrap" : "clip"}>{title}</strong>,
              time: index === 0 ? t("Working") : index * 4 + "m",
              environment: (
                <>
                  <Server />
                  {!layout.compactEnvironment && (remote ? "Studio PC" : t("Local"))}
                </>
              ),
              branch: (
                <>
                  <GitBranch />
                  {!layout.compactBranch && branch}
                </>
              ),
              terminals: index === 0 && (
                <>
                  <SquareTerminal />2
                </>
              ),
              subagents: index === 0 && <Bot />,
              pullRequest: index === 2 && (
                <>
                  <GitPullRequest />
                  #21
                </>
              ),
              issues: index === 3 && (
                <>
                  <Bug />
                  #8
                </>
              ),
              agent: <img alt="" src={index % 2 ? "/claude.svg" : "/codex.svg"} />,
            };
            return (
              <button key={title} aria-pressed={active === index} onClick={() => select(index)}>
                {shownRowLines(layout, (item) => !!items[item]).map(({ line, items: tokens }) => (
                  <span key={line}>
                    {tokens.map((item, at) => (
                      <Fragment key={at}>{items[item]}</Fragment>
                    ))}
                    {index === 0 && line === "top" && layout.hidden.includes("time") && items.time}
                  </span>
                ))}
              </button>
            );
          })}
          <span
            className="layout-resize"
            role="slider"
            aria-label={t("Preview width")}
            aria-valuenow={width}
            aria-valuemin={220}
            aria-valuemax={560}
            tabIndex={0}
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                const box = e.currentTarget.parentElement!.getBoundingClientRect();
                resize(
                  Math.min(560, Math.max(220, Math.round((e.clientX - box.x - box.width / 2) * 2))),
                );
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                resize(Math.min(560, Math.max(220, width + (e.key === "ArrowLeft" ? -10 : 10))));
              }
            }}
          />
        </div>
      </div>
    </>
  );
}
export function RowLayoutDialog({ layout, save, reset }: EditorProps & { reset?: () => void }) {
  const [open, show] = useState(false);
  const close = () => show(false);
  return (
    <>
      <button className="pref-action" aria-haspopup="dialog" onClick={() => show(true)}>
        {t("Customize")}
      </button>
      {open && (
        <Modal className="layout-dialog" label={t("Sidebar thread rows")} close={close}>
          <header>
            <h2>{t("Sidebar thread rows")}</h2>
            <p>{t("Choose what each thread row shows, and where.")}</p>
          </header>
          <div className="scroll layout-content">
            <RowPreview layout={completeRowLayout(layout)} />
            <RowLayoutEditor {...{ layout, save }} />
          </div>
          <DialogActions>
            <DialogButton disabled={!reset} onClick={reset}>
              {t("Reset to default")}
            </DialogButton>
            <DialogButton data-initial-focus variant="primary" onClick={close}>
              {t("Done")}
            </DialogButton>
          </DialogActions>
        </Modal>
      )}
    </>
  );
}
