import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { FileCode, Paperclip, X } from "@w-code/icons";
import type { AgentReply, AgentRequest } from "@w-code/agents";
import type { Attachment } from "@w-code/contracts";
import { usePreferences } from "../settings/context";
import { CheckMark } from "../ui/Checkbox";
import { Keys } from "../ui/Keys";
import { TextArea } from "../ui/TextField";
import { attachmentPrompt } from "./attachments";
import { attachFiles, checkAttachments, useCopying } from "./files";
import { ReplyMarkdown, type ReplyActions } from "./reply/ReplyMarkdown";

type Answer = { choices: string[]; text: string; files: Attachment[] };
type Draft = { at: number; answers: Answer[] };
const blank: Answer = { choices: [], text: "", files: [] };
/** Half-written answers by request, so that another thread can be opened in between. */
const drafts = new Map<string, Draft>();

const ADVANCE = 200;
const mac = navigator.platform.startsWith("Mac");
const words = ({ choices, text }: Answer) => [...choices, text.trim()].filter(Boolean).join(", ");
const isAnswered = (answer: Answer) => !!words(answer) || answer.files.length > 0;

/** Agents also draw layouts without a code fence, where Markdown would drop the indentation. */
const drawn = (preview: string) =>
  /^\s*(?:```|~~~|[-*+] |\d+[.)] )/m.test(preview)
    ? preview
    : preview.replace(/^ +/gm, (spaces) => "\u00a0".repeat(spaces.length));

/** The option a key picks. In the answer box a digit types, so it needs Alt there. */
function pickedBy(event: KeyboardEvent, typing: boolean) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey !== typing) return;
  // Option types characters such as # on some Mac keyboards.
  if (typing && mac && /^[!-/:-~]$/.test(event.key)) return;
  const digit = typing ? /^Digit([1-9])$/.exec(event.code) : /^([1-9])$/.exec(event.key);
  return digit ? Number(digit[1]) - 1 : undefined;
}

/** One question at a time, after T3 Code's ComposerPendingUserInputPanel. */
export function Questions({
  request: { id, questions = [] },
  reply,
  actions,
}: {
  request: AgentRequest;
  reply: (answer: AgentReply) => Promise<void>;
  actions: ReplyActions;
}) {
  const card = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const advance = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [draft, setDraft] = useState<Draft>(
    () => drafts.get(id) ?? { at: 0, answers: questions.map(() => blank) },
  );
  const [pending, lock] = useState(false);
  const [typing, setTyping] = useState(false);
  const [error, setError] = useState("");
  const { resizeImages } = usePreferences();
  const copying = useCopying(id);
  const { at, answers } = draft;
  const question = questions[at];
  const { choices, text, files } = answers[at];
  const last = at === questions.length - 1;
  const done = (i: number) => !!questions[i].optional || isAnswered(answers[i]);
  const ready = last ? questions.every((_, i) => done(i)) : done(at);

  function change(update: (now: Draft) => Draft) {
    const now = update(drafts.get(id) ?? draft);
    drafts.set(id, now);
    setDraft(now);
  }
  const answer = (index: number, update: (now: Answer) => Partial<Answer>) =>
    change((now) => ({
      ...now,
      answers: now.answers.map((item, i) => (i === index ? { ...item, ...update(item) } : item)),
    }));
  function go(to: number) {
    clearTimeout(advance.current);
    const focused = !!card.current?.contains(document.activeElement);
    flushSync(() => {
      setError("");
      change((now) => ({ ...now, at: to }));
    });
    card.current?.scrollTo({ top: 0 });
    // What had the focus is gone or belongs to another question now.
    if (focused)
      (
        card.current?.querySelector<HTMLElement>('[aria-checked="true"], [aria-checked]') ?? box.current
      )?.focus();
  }
  function choose(label: string, byKey = false) {
    if (pending) return;
    clearTimeout(advance.current);
    flushSync(() =>
      answer(at, ({ choices }) =>
        !question.multiSelect
          ? { choices: [label], text: "" }
          : {
              choices: choices.includes(label)
                ? choices.filter((item) => item !== label)
                : [...choices, label],
            },
      ),
    );
    if (question.multiSelect) return;
    if (!last) advance.current = setTimeout(() => go(at + 1), ADVANCE);
    else if (byKey) next.current?.focus();
  }
  async function send(value: AgentReply) {
    if (pending) return;
    clearTimeout(advance.current);
    lock(true);
    try {
      await reply(value);
      drafts.delete(id);
    } finally {
      lock(false);
    }
  }
  function submit() {
    if (!ready || copying) return;
    if (!last) return go(at + 1);
    const attached = questions.flatMap(({ question }, i) =>
      answers[i].files.length
        ? [
            [
              question,
              answers[i].files.map((item) => ({
                name: item.name,
                file: item.file,
                prompt: attachmentPrompt(item) ?? "",
              })),
            ],
          ]
        : [],
    );
    void send({
      allow: true,
      answers: Object.fromEntries(questions.map(({ question }, i) => [question, words(answers[i])])),
      ...(attached.length && { files: Object.fromEntries(attached) }),
    });
  }
  async function attach(picked: File[]) {
    if (!picked.length) return;
    if (copying) return setError("Wait for the files to finish attaching before adding more.");
    setError("");
    try {
      const all = answers.flatMap((item) => item.files);
      checkAttachments([...all, ...picked.map(({ name }) => ({ name }))]);
      const { added, failed } = await attachFiles(id, picked, all, resizeImages);
      answer(at, ({ files }) => ({ files: [...files, ...added] }));
      setError(failed.join("\n"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  useEffect(() => () => clearTimeout(advance.current), []);
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      const { target } = event;
      const chat = card.current?.closest(".agent-chat");
      const writing = target === box.current;
      // The keys are for the first card of the chat in use, and not for another field in it.
      if (
        event.defaultPrevented ||
        !(target instanceof HTMLElement) ||
        chat?.querySelector(".chat-questions") !== card.current ||
        (target === document.body
          ? !!chat?.closest(".side-chat")
          : target.closest(".agent-chat") !== chat) ||
        (!writing &&
          target.closest("input, textarea, select, [contenteditable], [role=menu], [role=dialog]"))
      )
        return;
      const option = question.options?.[pickedBy(event, writing) ?? -1];
      if (!option) return;
      event.preventDefault();
      if (!event.repeat) choose(option.label, true);
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  return (
    <div
      ref={card}
      className="chat-request chat-questions scroll"
      role="group"
      aria-label="Agent questions"
    >
      <div className="row">
        <strong className="fill">{question.header?.trim() || "Waiting for input"}</strong>
        {questions.length > 1 && (
          <small aria-label={`Question ${at + 1} of ${questions.length}`}>
            {at + 1}/{questions.length}
          </small>
        )}
      </div>
      <div key={at} role="group" aria-label={question.question}>
        <ReplyMarkdown className="chat-question" text={question.question} actions={actions} />
        {question.options?.map(({ label, description, preview }, i) => (
          <div key={i}>
            <button
              className="chat-option"
              role={question.multiSelect ? "checkbox" : "radio"}
              aria-checked={choices.includes(label)}
              aria-label={label}
              aria-description={description}
              aria-keyshortcuts={i < 9 ? `${i + 1} Alt+${i + 1}` : undefined}
              disabled={pending}
              onClick={() => choose(label)}
            >
              <CheckMark checked={choices.includes(label)} round={!question.multiSelect} />
              <span className="fill">
                {label}
                {description && description !== label && <small>{description}</small>}
              </span>
              {i < 9 && <Keys keys={(typing ? (mac ? "⌥+" : "Alt+") : "") + (i + 1)} aria-hidden />}
            </button>
            {preview && (
              <ReplyMarkdown className="chat-preview" text={drawn(preview)} actions={actions} />
            )}
          </div>
        ))}
        {!question.closed && (
          <TextArea
            ref={box}
            rows={1}
            aria-label={question.question}
            placeholder={question.optional ? "Write an answer, or leave it empty…" : "Write an answer…"}
            disabled={pending}
            value={text}
            onFocus={() => setTyping(true)}
            onBlur={() => setTyping(false)}
            onChange={(event) => {
              const { value } = event.target;
              clearTimeout(advance.current);
              answer(at, ({ choices }) => ({
                text: value,
                choices: question.multiSelect ? choices : [],
              }));
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              submit();
            }}
            onPaste={(event) => {
              const pasted = [...event.clipboardData.files];
              if (!pasted.length) return;
              event.preventDefault();
              void attach(pasted);
            }}
          />
        )}
        {(files.length > 0 || copying) && (
          <div className="chat-files">
            {files.map((file, i) => (
              <button
                key={i}
                data-tip={"Remove attachment · " + file.name}
                disabled={pending || !!copying}
                onClick={() => answer(at, ({ files }) => ({ files: files.filter((_, n) => n !== i) }))}
              >
                {file.image ? <img src={file.image} alt="" /> : <FileCode />}
                <span className="clip">{file.name}</span>
                <X />
              </button>
            ))}
            {copying && <small role="status">Attaching…</small>}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="chat-approval-actions">
        <button ref={next} disabled={pending || !ready || !!copying} onClick={submit}>
          {last ? "Submit answers" : "Next"}
        </button>
        {at > 0 && (
          <button disabled={pending} onClick={() => go(at - 1)}>
            Back
          </button>
        )}
        {!question.closed && (
          <button
            data-tip
            aria-label="Attach files"
            disabled={pending || !!copying}
            onClick={() => picker.current?.click()}
          >
            <Paperclip />
          </button>
        )}
        <input
          ref={picker}
          hidden
          type="file"
          multiple
          onChange={(event) => {
            void attach([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
        <button disabled={pending} onClick={() => send({ allow: false })}>
          Skip
        </button>
      </div>
    </div>
  );
}
