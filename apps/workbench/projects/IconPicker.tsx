// Follows T3 Code's ProjectIconPickerDialog: an icon, an emoji or a monogram, with a preview.
import { createElement, useId, useState, type KeyboardEvent } from "react";
import { Search } from "lucide-react";
import type { Project, ProjectIcon as Icon } from "../../../packages/protocol";
import { projectColors } from "../../../packages/protocol/project";
import { Modal } from "../ui/dialogs";
import { emojiGroups, glyph, glyphGroups } from "./glyphs";
import { draftIcon, glyphLabel, iconDraft, matchGlyphs, type IconDraft } from "./model";
import { ProjectIcon } from "./ProjectIcon";

const kinds = { glyph: "Icons", emoji: "Emoji", monogram: "Monogram" } as const;
const glyphNames = glyphGroups.flatMap((group) => Object.keys(group.icons));
const listedEmojis = emojiGroups.flatMap((group) => Object.keys(group.emojis));

export function IconPicker({
  project,
  save,
  close,
}: {
  project: Pick<Project, "id" | "name" | "icon">;
  save: (icon: Icon) => void;
  close: () => void;
}) {
  const descriptionId = useId();
  const [draft, setDraft] = useState(() => iconDraft(project.icon, project.name));
  const icon = draftIcon(draft);
  function submit() {
    if (!icon) return;
    save(icon);
    close();
  }
  return (
    <Modal
      label="Choose project icon"
      className="wc-confirm pj-picker"
      descriptionId={descriptionId}
      close={close}
    >
      <div className="wc-confirm-copy">
        <h2>Choose project icon</h2>
        <p id={descriptionId}>Choose an icon, emoji, or monogram.</p>
      </div>
      <div className="pj-picker-body">
        <div className="pj-picker-preview">
          <ProjectIcon project={{ ...project, icon }} className="pj-preview" />
          <div>
            <span className="clip">{project.name}</span>
            <small>{draft.kind === "glyph" ? glyphLabel(draft.glyph) : kinds[draft.kind]}</small>
          </div>
        </div>
        <IconFields {...{ draft, setDraft, submit }} />
      </div>
      <div className="wc-confirm-actions">
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button type="button" className="wc-primary" disabled={!icon} onClick={submit}>
          Save icon
        </button>
      </div>
    </Modal>
  );
}

/** The kinds of icon with their choices. Enter in a text box submits. */
export function IconFields({
  draft,
  setDraft,
  submit,
}: {
  draft: IconDraft;
  setDraft: (draft: IconDraft) => void;
  submit: () => void;
}) {
  const [query, setQuery] = useState("");
  // Emptying the box for another emoji puts back the one picked from the grid.
  const [picked, setPicked] = useState(() => (listedEmojis.includes(draft.emoji) ? draft.emoji : ""));
  const [custom, setCustom] = useState(() => (picked ? "" : draft.emoji));
  const edit = (patch: Partial<IconDraft>) => setDraft({ ...draft, ...patch });
  const icon = draftIcon(draft);
  function enter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter" || e.repeat || e.nativeEvent.isComposing) return;
    e.preventDefault();
    submit();
  }
  const glyphs = (names: string[]) => (
    <div className="pj-grid">
      {names.map((name) => (
        <button
          key={name}
          type="button"
          data-tip
          aria-label={glyphLabel(name)}
          aria-pressed={draft.glyph === name}
          data-color={draft.glyph === name ? draft.color : undefined}
          onClick={() => edit({ glyph: name })}
        >
          {createElement(glyph(name))}
        </button>
      ))}
    </div>
  );
  const matches = matchGlyphs(glyphNames, query);
  return (
    <>
      <div className="pj-picker-kinds" role="group" aria-label="Icon type">
        {(Object.keys(kinds) as IconDraft["kind"][]).map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={draft.kind === kind}
            onClick={() => edit({ kind })}
          >
            {kinds[kind]}
          </button>
        ))}
      </div>
      {draft.kind !== "emoji" && (
        <div>
          <p className="pj-picker-label">Color</p>
          <div className="pj-swatches" role="group" aria-label="Icon color">
            {projectColors.map((color) => (
              <button
                key={color}
                type="button"
                data-tip
                aria-label={color[0].toUpperCase() + color.slice(1)}
                aria-pressed={draft.color === color}
                onClick={() => edit({ color })}
              >
                <span className="pj-swatch" data-color={color} />
              </button>
            ))}
          </div>
        </div>
      )}
      {draft.kind === "glyph" ? (
        <>
          <label className="pj-picker-search">
            <Search />
            <input
              type="text"
              role="searchbox"
              aria-label="Search icons"
              placeholder="Search icons"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="pj-picker-options scroll">
            {!query.trim() ? (
              glyphGroups.map((group) => (
                <section key={group.label} aria-label={group.label}>
                  <p className="pj-picker-label">{group.label}</p>
                  {glyphs(Object.keys(group.icons))}
                </section>
              ))
            ) : matches.length ? (
              glyphs(matches)
            ) : (
              <p>No icons found.</p>
            )}
          </div>
        </>
      ) : draft.kind === "emoji" ? (
        <>
          <div className="pj-picker-options scroll">
            {emojiGroups.map((group) => (
              <section key={group.label} aria-label={group.label}>
                <p className="pj-picker-label">{group.label}</p>
                <div className="pj-grid">
                  {Object.entries(group.emojis).map(([emoji, label]) => (
                    <button
                      key={emoji}
                      type="button"
                      data-tip
                      aria-label={label}
                      aria-pressed={draft.emoji === emoji}
                      onClick={() => {
                        setCustom("");
                        setPicked(emoji);
                        edit({ emoji });
                      }}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
          <label className="pj-picker-field">
            <span className="pj-picker-label">Or paste any emoji</span>
            <input
              type="text"
              aria-label="Custom emoji"
              placeholder="Paste an emoji"
              autoComplete="off"
              aria-invalid={!icon}
              value={custom}
              onChange={(e) => {
                setCustom(e.target.value);
                edit({ emoji: e.target.value.trim() ? e.target.value : picked });
              }}
              onKeyDown={enter}
            />
          </label>
        </>
      ) : (
        <label className="pj-picker-field">
          <span className="pj-picker-label">Letters</span>
          <input
            type="text"
            aria-label="Monogram letters"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!icon}
            value={draft.letters}
            onChange={(e) => edit({ letters: e.target.value })}
            onKeyDown={enter}
          />
          <small>One or two letters or numbers.</small>
        </label>
      )}
    </>
  );
}
