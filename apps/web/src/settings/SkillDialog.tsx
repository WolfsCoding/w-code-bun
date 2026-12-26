import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { closeFile, Editor } from "@w-code/editor";
import { Plus, Upload, X } from "@w-code/icons";
import {
  fileText,
  SKILL_FILE,
  skillFileProblem,
  skillProblem,
  type SkillDetail,
  type SkillDraft,
  type SkillFile,
} from "@w-code/contracts/skill";
import { FileIcon } from "../explorer/FileIcon";
import { t } from "../i18n";
import { ConfirmDialog, DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Segments } from "../ui/Segments";
import { TextField } from "../ui/TextField";
import type { SettingsController } from "./preferences";

const template = `# What to do

Say what the result should be.

## Steps

1. First, …
2. Then, …

## Rules

- Always …
- Never …
`;
const empty: SkillDetail = { name: "", description: "", automatic: true, body: template, files: [] };

/** `data` is what a file from the computer holds, in Base64, when it cannot be edited here. */
type DraftFile = SkillFile & { data?: string };
// As Base64 this stays below what the host takes in one request.
const uploadLimit = 20 * 1024 * 1024;
async function readUpload(file: File): Promise<DraftFile> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = fileText(bytes);
  if (text !== undefined) return { path: file.name, text };
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { path: file.name, data: btoa(binary) };
}

type Props = {
  controller: SettingsController;
  /** The skill to edit, or undefined for a new one. */
  skill?: SkillDetail;
  /** The names of the other skills. */
  taken: string[];
  save: (skill: SkillDraft) => Promise<void>;
  close: () => void;
};
export function SkillDialog({ controller, skill, taken, save, close }: Props) {
  const start = skill ?? empty;
  const [name, setName] = useState(start.name);
  const [description, setDescription] = useState(start.description);
  const [automatic, setAutomatic] = useState(start.automatic);
  const [body, setBody] = useState(start.body);
  const [files, setFiles] = useState<DraftFile[]>(start.files);
  const [open, setOpen] = useState(SKILL_FILE);
  /** The path of a file about to be made. */
  const [naming, setNaming] = useState<string>();
  const [fileProblem, setFileProblem] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [failure, setFailure] = useState("");
  const upload = useRef<HTMLInputElement>(null);
  // The editor keeps the text and undo steps of a file by its workspace.
  const workspace = "skill" + useId();
  const opened = useRef(new Set([SKILL_FILE]));
  useEffect(() => {
    const paths = opened.current;
    return () => paths.forEach((path) => closeFile(path, workspace));
  }, [workspace]);
  const { fontSize, wordWrap } = controller.preferences;

  const written = files.flatMap(({ path, text, data }): SkillDraft["written"] => {
    if (data !== undefined) return [{ path, content: data, encoding: "base64" }];
    const before = start.files.find((file) => file.path === path);
    return text === undefined || text === before?.text
      ? []
      : [{ path, content: text, encoding: "utf8" }];
  });
  const paths = files.map(({ path }) => path);
  const removed = start.files.map(({ path }) => path).filter((path) => !paths.includes(path));
  const draft = { name, description, automatic, body, written, removed };
  const problem = attempted ? skillProblem(draft, taken) : undefined;
  const problemIn = (field: "name" | "description" | "body") =>
    problem?.field === field && <p role="alert">{t(problem.message)}</p>;
  const changed =
    name !== start.name ||
    description !== start.description ||
    automatic !== start.automatic ||
    body !== start.body ||
    written.length + removed.length > 0;
  const leave = () => (changed ? setLeaving(true) : close());

  const show = (path: string) => {
    opened.current.add(path);
    setFileProblem("");
    setOpen(path);
  };
  const include = (added: DraftFile[]) => {
    setFiles((all) => [...all, ...added].sort((a, b) => a.path.localeCompare(b.path)));
    show(added[0].path);
  };
  function create() {
    if (naming === undefined) return;
    const path = naming.trim().replaceAll("\\", "/");
    const problem = path ? skillFileProblem(path, paths) : undefined;
    setFileProblem(problem ? t(problem) : "");
    if (problem) return;
    setNaming(undefined);
    if (path) include([{ path, text: "" }]);
  }
  async function attach(picked: File[]) {
    setFileProblem("");
    const names = [...paths];
    for (const { name } of picked) {
      const problem = skillFileProblem(name, names);
      if (problem) return setFileProblem(`${name}: ${t(problem)}`);
      names.push(name);
    }
    const sent = written.reduce((sum, { content }) => sum + content.length, 0);
    if (picked.reduce((sum, { size }) => sum + size, sent) > uploadLimit)
      return setFileProblem(t("These files are too large. Add up to 20 MB at once."));
    try {
      include(await Promise.all(picked.map(readUpload)));
    } catch (error) {
      setFileProblem((error as Error).message);
    }
  }
  function discard(path: string) {
    if (open === path) setOpen(SKILL_FILE);
    closeFile(path, workspace);
    setFiles((all) => all.filter((file) => file.path !== path));
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setAttempted(true);
    const problem = skillProblem(draft, taken);
    if (problem?.field === "body") setOpen(SKILL_FILE);
    if (saving || problem) return;
    setSaving(true);
    setFailure("");
    try {
      await save(draft);
      close();
    } catch (error) {
      setFailure(error instanceof Error ? t(error.message) : String(error));
      setSaving(false);
    }
  }
  const title = skill ? t("Edit skill") : t("New skill");
  const text = open === SKILL_FILE ? body : files.find(({ path }) => path === open)?.text;
  return (
    <>
      <Modal
        label={title}
        className="wc-confirm pj-action mcp-dialog skill-dialog"
        dismissable={false}
        close={leave}
      >
        <form onSubmit={submit} noValidate>
          <div className="wc-confirm-copy">
            <h2>{title}</h2>
            <p>{t("A skill teaches agents how you want a certain kind of task done.")}</p>
          </div>
          <div className="pj-picker-body">
            <div>
              <label className="pj-picker-field">
                <span className="pj-picker-label">{t("Name")}</span>
                <TextField
                  data-initial-focus={!skill || undefined}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="release-notes"
                  maxLength={64}
                  aria-invalid={problem?.field === "name"}
                  value={name}
                  onChange={(e) => setName(e.target.value.toLowerCase().replace(/[\s_]+/g, "-"))}
                />
              </label>
              {problemIn("name")}
            </div>
            <div>
              <label className="pj-picker-field">
                <span className="pj-picker-label">{t("When to use it")}</span>
                <TextField
                  autoComplete="off"
                  maxLength={1024}
                  placeholder={t("Use this when I ask for release notes or a changelog.")}
                  aria-invalid={problem?.field === "description"}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
              {problemIn("description")}
            </div>
            <div className="skill-start">
              <span className="pj-picker-label">{t("Started by")}</span>
              <Segments
                label={t("Started by")}
                value={automatic ? "agents" : "command"}
                options={[
                  ["agents", t("Agents and slash command")],
                  ["command", t("Slash command only")],
                ]}
                onChange={(value) => setAutomatic(value === "agents")}
              />
            </div>
            <div className="skill-text">
              <div>
                <span className="pj-picker-label">{t("Files")}</span>
                <button
                  type="button"
                  className="pref-action"
                  onClick={() => {
                    setFileProblem("");
                    setNaming("");
                  }}
                >
                  <Plus />
                  {t("New file")}
                </button>
                <button type="button" className="pref-action" onClick={() => upload.current!.click()}>
                  <Upload />
                  {t("Upload…")}
                </button>
                <input
                  ref={upload}
                  hidden
                  type="file"
                  multiple
                  aria-label={t("Upload files")}
                  onChange={(e) => {
                    const picked = [...(e.target.files ?? [])];
                    e.target.value = "";
                    if (picked.length) void attach(picked);
                  }}
                />
              </div>
              {fileProblem && <p role="alert">{fileProblem}</p>}
              <div className="skill-files" data-invalid={problem?.field === "body" || undefined}>
                <ul>
                  {naming !== undefined && (
                    <li>
                      <TextField
                        autoFocus
                        size="sm"
                        code
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={t("File name")}
                        aria-invalid={!!fileProblem}
                        placeholder="scripts/check.sh"
                        value={naming}
                        onChange={(e) => setNaming(e.target.value)}
                        onBlur={create}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            create();
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            setFileProblem("");
                            setNaming(undefined);
                          }
                        }}
                      />
                    </li>
                  )}
                  {[SKILL_FILE, ...paths].map((path) => (
                    <li key={path}>
                      <button
                        type="button"
                        data-tip={path}
                        aria-current={path === open || undefined}
                        onClick={() => show(path)}
                      >
                        <FileIcon path={path} />
                        <span>{path}</span>
                      </button>
                      {path !== SKILL_FILE && (
                        <button
                          type="button"
                          data-tip
                          aria-label={t("Remove {name}", { name: path })}
                          onClick={() => discard(path)}
                        >
                          <X />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                {text === undefined ? (
                  <p>{t("This file can't be edited here.")}</p>
                ) : (
                  <Editor
                    path={open}
                    workspace={workspace}
                    value={text}
                    onChange={(value) =>
                      open === SKILL_FILE
                        ? setBody(value)
                        : setFiles((all) =>
                            all.map((file) => (file.path === open ? { ...file, text: value } : file)),
                          )
                    }
                    onSave={() => void submit()}
                    onCursor={() => {}}
                    takesFocus={() => open !== SKILL_FILE}
                    theme={controller.look.base}
                    fontSize={fontSize}
                    wordWrap={wordWrap}
                  />
                )}
              </div>
              {problemIn("body")}
            </div>
            {failure && <p role="alert">{failure}</p>}
          </div>
          <DialogActions busy={saving}>
            <DialogButton onClick={leave}>{t("Cancel")}</DialogButton>
            <DialogButton type="submit" variant="primary" aria-disabled={saving}>
              {skill ? t("Save skill") : t("Add skill")}
            </DialogButton>
          </DialogActions>
        </form>
      </Modal>
      {leaving && (
        <ConfirmDialog
          dialog={{
            title: t("Discard your changes?"),
            description: t("What you changed in this skill isn't saved yet."),
            confirmLabel: t("Discard changes"),
            cancelLabel: t("Keep editing"),
            destructive: true,
            onConfirm: close,
          }}
          close={() => setLeaving(false)}
        />
      )}
    </>
  );
}
