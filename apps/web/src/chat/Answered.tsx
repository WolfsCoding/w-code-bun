import { FileCode, MessageCircleQuestionMark } from "@w-code/icons";
import type { Asked } from "@w-code/agents";
import { ReplyMarkdown, type ReplyActions } from "./reply/ReplyMarkdown";

/** What the agent asked in the turn, with what the user answered. */
export function Answered({ asked, actions }: { asked: Asked[]; actions: ReplyActions }) {
  return (
    <dl className="chat-answered" aria-label="Answered questions">
      {asked.map(({ question, answer, files }, i) => (
        <div key={i}>
          <dt>
            <MessageCircleQuestionMark aria-hidden />
            <ReplyMarkdown className="fill" text={question} actions={actions} />
            {answer || files?.length ? <span className="chat-answered-label">Answered</span> : null}
          </dt>
          {answer && <dd className="scroll">{answer}</dd>}
          {files?.map(({ name }, n) => (
            <dd className="row" key={n}>
              <FileCode aria-hidden />
              <span className="clip">{name}</span>
            </dd>
          ))}
          {!answer && !files && <dd className="muted">Skipped</dd>}
        </div>
      ))}
    </dl>
  );
}
