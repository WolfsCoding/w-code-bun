import { useState } from "react";
import { ScrollView, StyleSheet, View as Box } from "react-native";
import {
  linkOf,
  type PullAction,
  type PullDetail,
  type PullRef,
  type PullThread,
  type ReviewVerdict,
} from "../../../../packages/pulls/model";
import { startAbout } from "../core/about";
import type { Phone } from "../core/phone";
import { activityOf, isBad, offersOf, statusOf, wordOf, type Offer } from "../core/pulls";
import type { Session } from "../core/session";
import { Button, Header, kit, Label, Problem, Row, Sheet, useWork } from "../ui/kit";
import { useLoad, Waiting } from "../ui/load";
import { openLink } from "../ui/Markdown";
import { color } from "../ui/theme";
import { PullFiles } from "./PullFiles";
import { Confirm, Remark, Say, Section, Written } from "./Remarks";

/** Writes to the pull request on screen, and reads it again. */
export type Act = (action: PullAction) => Promise<void>;
type Props = { phone: Phone; session: Session; project: string; root: string; pull: PullRef };

export function Pull({ phone, session, project, root, pull }: Props) {
  const key = [root, pull.host, pull.repository, pull.number].join("/");
  const read = useLoad(key, () => session.callIn(root, "pull", pull));
  const [page, setPage] = useState<"overview" | "files">("overview");
  const [menu, setMenu] = useState(false);
  const [offer, setOffer] = useState<Offer>();
  const { busy, problem, run } = useWork();
  const item = read.data;
  const act: Act = async (action) => {
    await session.callIn(root, "pullAction", pull, action);
    read.reload();
  };
  return (
    <Box style={kit.body}>
      <Header
        title={item?.title ?? "#" + pull.number}
        detail={
          <Label style={kit.small} lines={1}>
            {`${pull.repository} #${pull.number}`}
          </Label>
        }
        back={phone.back}
      >
        {item && (
          <Button style={kit.quiet} onPress={() => setMenu(true)}>
            Menu
          </Button>
        )}
      </Header>
      {!item ? (
        <Waiting load={read} />
      ) : (
        <>
          <Box style={styles.tabs}>
            {(["overview", "files"] as const).map((name) => (
              <Button
                key={name}
                kind={page === name ? "main" : "plain"}
                style={styles.half}
                onPress={() => setPage(name)}
              >
                {name === "files" ? `Files (${item.changedFiles})` : "Overview"}
              </Button>
            ))}
          </Box>
          {!!(problem || read.problem) && (
            <Box style={kit.caption}>
              <Problem>{problem || read.problem}</Problem>
            </Box>
          )}
          {page === "overview" ? (
            <Overview item={item} draft={key} act={act} />
          ) : (
            <PullFiles
              key={item.sha}
              item={item}
              draft={key}
              act={act}
              load={(page) => session.callIn(root, "pullFiles", pull, page)}
            />
          )}
        </>
      )}
      {menu && item && (
        <Sheet title={"#" + item.number + " " + item.title} close={() => setMenu(false)}>
          {offersOf(item).map((offer) => (
            <Row
              key={offer.title}
              title={offer.title}
              onPress={() => {
                setMenu(false);
                if (offer.ask) setOffer(offer);
                else if (!busy) void run(() => act(offer.action));
              }}
            />
          ))}
          <Row
            title="New thread about this"
            onPress={() => {
              const about = { project, pullRequests: [linkOf(item)] };
              const text = `Pull request #${item.number}: ${item.title}\n${item.url}\n\n`;
              startAbout(phone, session.computer.id, about, text);
            }}
          />
          <Row
            title={"Open on " + item.service}
            onPress={() => {
              setMenu(false);
              openLink(item.url);
            }}
          />
          <Row
            title="Refresh"
            onPress={() => {
              setMenu(false);
              read.reload();
            }}
          />
        </Sheet>
      )}
      {offer?.ask && (
        <Confirm ask={offer.ask} run={() => act(offer.action)} close={() => setOffer(undefined)} />
      )}
    </Box>
  );
}

function Overview({ item, draft, act }: { item: PullDetail; draft: string; act: Act }) {
  const status = statusOf(item);
  const facts = [
    item.state === "open" ? item.merge.blocked : undefined,
    item.merge.waiting && (item.merge.waiting === "queue" ? "In the merge queue" : "Auto-merge is on"),
    item.requested.length && "Waits for a review by " + item.requested.join(", "),
    item.labels.map(({ name }) => name).join(", "),
  ].filter(Boolean);
  return (
    <ScrollView contentContainerStyle={kit.page} keyboardShouldPersistTaps="handled">
      <Box>
        <Label style={kit.small}>
          <Label style={[kit.small, isBad(status) && { color: color.negative }]}>{status}</Label>
          {` · ${item.author} · ${item.head} into ${item.base}`}
          {item.additions !== undefined && ` · +${item.additions} −${item.deletions}`}
        </Label>
        {facts.map((fact, i) => (
          <Label key={i} style={kit.small}>
            {fact}
          </Label>
        ))}
      </Box>
      <Written text={item.body} />
      <Checks runs={item.runs} />
      <Section>Conversation</Section>
      {item.partial && (
        <Label style={kit.small}>{`Only recent activity is here. ${item.service} has all of it.`}</Label>
      )}
      {activityOf(item).map(({ id, event, thread }) =>
        thread ? (
          <Thread key={id} thread={thread} draft={draft} act={act} />
        ) : (
          <Remark
            key={id}
            author={event.author}
            date={event.date}
            note={event.state && wordOf(event.state)}
            text={event.body}
          />
        ),
      )}
      {item.can.includes("comment") && (
        <Say
          draft={draft + "#comment"}
          label="Leave a comment"
          submit="Comment"
          send={(body) => act({ kind: "comment", body })}
        />
      )}
      {item.can.includes("review") && <Review item={item} draft={draft} act={act} />}
    </ScrollView>
  );
}
/** The checks that failed, and the others on demand. */
function Checks({ runs }: Pick<PullDetail, "runs">) {
  const [all, setAll] = useState(false);
  if (!runs.length) return null;
  const word = (state: string) => wordOf(state).replace(/^Checks (.)/, (_, l) => l.toUpperCase());
  const failed = runs.filter(({ state }) => isBad(state));
  return (
    <Box style={styles.box}>
      <Row
        title={failed.length ? `${failed.length} of ${runs.length} checks failed` : "Checks"}
        value={all ? "Hide" : `Show all ${runs.length}`}
        onPress={() => setAll(!all)}
      />
      {(all ? runs : failed).map(({ name, state, url }, i) => (
        <Row key={i} title={name} onPress={() => url && openLink(url)}>
          <Label style={[kit.small, isBad(state) && { color: color.negative }]}>{word(state)}</Label>
        </Row>
      ))}
    </Box>
  );
}
function Thread({ thread, draft, act }: { thread: PullThread; draft: string; act: Act }) {
  const { id, path, line, comments, resolved } = thread;
  const [isOpen, setOpen] = useState(!resolved);
  const { busy, problem, run } = useWork();
  const count = comments.length === 1 ? "1 comment" : comments.length + " comments";
  return (
    <Box style={styles.box}>
      <Row
        title={path + (line ? ":" + line : "")}
        detail={[count, resolved && "resolved", thread.outdated && "outdated"]
          .filter(Boolean)
          .join(" · ")}
        onPress={() => setOpen(!isOpen)}
      />
      {isOpen && (
        <Box style={styles.inside}>
          {comments.map((item) => (
            <Remark key={item.id} author={item.author} date={item.date} text={item.body} />
          ))}
          {thread.canReply && (
            <Say
              draft={draft + "#" + id}
              label="Reply"
              submit="Send reply"
              send={(body) => act({ kind: "reply", thread: id, body })}
            />
          )}
          <Problem>{problem}</Problem>
          {thread.canResolve && (
            <Button
              disabled={busy}
              onPress={() => run(() => act({ kind: "resolve", thread: id, resolved: !resolved }))}
            >
              {resolved ? "Unresolve" : "Resolve"}
            </Button>
          )}
        </Box>
      )}
    </Box>
  );
}
const words: Record<ReviewVerdict, string> = {
  approve: "Approve",
  "request changes": "Request changes",
  comment: "Comment",
};
/** A verdict on the commit that is on screen. A plain comment has its own box. */
function Review({ item, draft, act }: { item: PullDetail; draft: string; act: Act }) {
  const [verdict, setVerdict] = useState<ReviewVerdict>();
  const { busy, problem, run } = useWork();
  const offered = item.verdicts.filter((verdict) => verdict !== "comment");
  if (!offered.length) return null;
  async function review(verdict: ReviewVerdict, body: string) {
    await act({ kind: "review", sha: item.sha, verdict, body, comments: [] });
    setVerdict(undefined);
  }
  return (
    <>
      <Section>Your review</Section>
      <Box style={styles.pair}>
        {offered.map((verdict) => (
          <Button key={verdict} style={styles.half} onPress={() => setVerdict(verdict)}>
            {words[verdict] + "…"}
          </Button>
        ))}
      </Box>
      {verdict && (
        <Sheet
          title={`${words[verdict]}: #${item.number} at ${item.sha.slice(0, 7)}`}
          close={() => setVerdict(undefined)}
        >
          <Box style={kit.form}>
            <Say
              draft={draft + "#review"}
              label={verdict === "approve" ? "Say something about it" : "What should change?"}
              submit={words[verdict] + " with this text"}
              send={(body) => review(verdict, body)}
            />
            {verdict === "approve" && (
              <>
                <Problem>{problem}</Problem>
                <Button disabled={busy} onPress={() => run(() => review(verdict, ""))}>
                  Approve without a text
                </Button>
              </>
            )}
          </Box>
        </Sheet>
      )}
    </>
  );
}
const styles = StyleSheet.create({
  tabs: { flexDirection: "row", gap: 8, padding: 12 },
  pair: { flexDirection: "row", gap: 8 },
  half: { flex: 1 },
  box: { borderRadius: 10, borderWidth: 1, borderColor: color.edge, overflow: "hidden" },
  inside: { gap: 10, padding: 10 },
});
