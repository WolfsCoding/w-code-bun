import { useState } from "react";
import { ScrollView, View as Box } from "react-native";
import {
  issueKey,
  issueName,
  issueRef,
  type CommentPage,
  type IssueDetail,
  type IssueRef,
} from "../../../../packages/issues/types";
import { startAbout } from "../core/about";
import { writeIssue, writesOf, type IssueMove } from "../core/issues";
import type { Phone } from "../core/phone";
import type { Session } from "../core/session";
import { Button, Header, kit, Label, Problem, Row, Sheet } from "../ui/kit";
import { Waiting } from "../ui/load";
import { usePages } from "../ui/pages";
import { openLink } from "../ui/Markdown";
import { Confirm, Remark, Say, Section, Written, ago } from "./Remarks";

type Props = { phone: Phone; session: Session; project: string; root: string; issue: IssueRef };
type Page = Pick<CommentPage, "comments"> & { next: string | null; item?: IssueDetail };

export function Issue({ phone, session, project, root, issue }: Props) {
  const key = root + "/" + issueKey(issue);
  // The issue itself comes with its newest comments, and every further page has older ones.
  const pages = usePages(key, async (after): Promise<Page> => {
    if (after === null) {
      const item = await session.callIn(root, "issueDetail", issue);
      return { item, comments: item.comments, next: item.older };
    }
    const { comments, older } = await session.callIn(root, "issueComments", issue, after);
    return { comments, next: older };
  });
  const [menu, setMenu] = useState(false);
  const [move, setMove] = useState<IssueMove>();
  const item = pages.data?.[0]?.item;
  const writes = item && writesOf(item);
  const comments = (pages.data ?? []).toReversed().flatMap((page) => page.comments);
  const act = async (write: Parameters<typeof writeIssue>[3]) => {
    await writeIssue(session, root, issue, write);
    pages.reload();
  };
  return (
    <Box style={kit.body}>
      <Header
        title={item?.title ?? issueName(issue)}
        detail={
          <Label style={kit.small} lines={1}>
            {issue.repository + " " + issueName(issue)}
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
      {!item || !writes ? (
        <Waiting load={pages} />
      ) : (
        <ScrollView contentContainerStyle={kit.page} keyboardShouldPersistTaps="handled">
          <Problem>{pages.problem}</Problem>
          <Label style={kit.small}>
            {[
              writes.status,
              item.author + ", " + ago(item.createdAt),
              item.assignees.length ? "Assigned to " + item.assignees.join(", ") : "",
              ...item.labels.map(({ name }) => name),
            ]
              .filter(Boolean)
              .join(" · ")}
          </Label>
          <Written text={item.body} />
          <Section>{comments.length ? "Comments" : "No comments yet"}</Section>
          <Problem>{pages.rest.problem}</Problem>
          {pages.rest.has && (
            <Button disabled={pages.rest.loading} onPress={pages.more}>
              {pages.rest.loading ? "Loading…" : "Show older comments"}
            </Button>
          )}
          {comments.map(({ id, author, createdAt, body }) => (
            <Remark key={id} author={author} date={createdAt} text={body} />
          ))}
          {writes.canComment && (
            <Say
              draft={key + "#comment"}
              label="Leave a comment"
              submit="Comment"
              send={(body) => act({ kind: "comment", body })}
            />
          )}
        </ScrollView>
      )}
      {menu && item && writes && (
        <Sheet title={issueName(item) + " " + item.title} close={() => setMenu(false)}>
          {writes.moves.map((move) => (
            <Row
              key={move.id}
              title={move.name + "…"}
              onPress={() => {
                setMenu(false);
                setMove(move);
              }}
            />
          ))}
          <Row
            title="New thread about this"
            onPress={() => {
              const { title, url } = item;
              const issues = [{ ...issueRef(item), title, url }];
              const text = `Issue ${issueName(item)}: ${title}\n${url}\n\n`;
              startAbout(phone, session.computer.id, { project, issues }, text);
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
              pages.reload();
            }}
          />
        </Sheet>
      )}
      {move && (
        <Confirm
          ask={{ title: move.name, text: `${issueName(issue)} ${item?.title}`, label: move.name }}
          run={() => act({ kind: "status", status: move.id })}
          close={() => setMove(undefined)}
        />
      )}
    </Box>
  );
}
