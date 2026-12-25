import { useState } from "react";
import { FlatList, View as Box } from "react-native";
import type { PullDetail, PullFile } from "../../../../packages/pulls/model";
import { nameOf } from "../../../workbench/app/state";
import { kit, Label, Row, Sheet } from "../ui/kit";
import { Waiting } from "../ui/load";
import { More, usePages } from "../ui/pages";
import { Patch, type PatchLine } from "../ui/Patch";
import type { Act } from "./Pull";
import { Say } from "./Remarks";

/** How many files the host sends at once, and how many times. */
const PAGE = 30;
const PAGES = 100;

/** The files a pull request changes, and the diff of the one that is picked. */
export function PullFiles(props: {
  item: PullDetail;
  draft: string;
  act: Act;
  load: (page: number) => Promise<PullFile[]>;
}) {
  const { item, draft, act } = props;
  const pages = usePages(draft + "@" + item.sha, async (after) => {
    const page = Number(after ?? 1);
    const files = await props.load(page);
    return { files, next: files.length < PAGE || page === PAGES ? null : String(page + 1) };
  });
  const [shown, setShown] = useState<PullFile>();
  const [line, setLine] = useState<PatchLine>();
  const canComment = item.can.includes("review") && item.verdicts.includes("comment");
  if (!pages.data) return <Waiting load={pages} />;
  if (!shown)
    return (
      <FlatList
        data={pages.data.flatMap(({ files }) => files)}
        keyExtractor={(file) => file.filename}
        onEndReached={pages.more}
        ListEmptyComponent={<Label style={kit.empty}>No files changed.</Label>}
        ListFooterComponent={<More pages={pages} />}
        renderItem={({ item: file }) => (
          <Row
            title={nameOf(file.filename)}
            detail={
              <Label style={kit.small} lines={1}>
                {(file.from ? file.from + " → " : "") + file.filename}
              </Label>
            }
            onPress={() => setShown(file)}
          >
            <Label style={kit.small}>{`+${file.additions} −${file.deletions}`}</Label>
          </Row>
        )}
      />
    );
  const { filename: path, patch } = shown;
  return (
    <Box style={kit.body}>
      <Row
        title={nameOf(path)}
        value="All files"
        detail={patch && canComment ? "Tap a line to comment on it" : path}
        onPress={() => setShown(undefined)}
      />
      {patch ? (
        <Patch patch={patch} onLine={canComment ? setLine : undefined} />
      ) : (
        <Label style={kit.empty}>
          {`${item.service} sent no diff. The file is binary, too large or only has a new name.`}
        </Label>
      )}
      {line && (
        <Sheet title={`${nameOf(path)}, line ${line.line}`} close={() => setLine(undefined)}>
          <Box style={kit.form}>
            <Label style={kit.small} lines={3}>
              {line.text.trim()}
            </Label>
            <Say
              draft={[draft, item.sha, path, line.side, line.line].join("#")}
              label="Comment on this line"
              submit="Comment"
              send={async (body) => {
                const comments = [{ path, line: line.line, side: line.side, body }];
                await act({ kind: "review", sha: item.sha, verdict: "comment", body: "", comments });
                setLine(undefined);
              }}
            />
          </Box>
        </Sheet>
      )}
    </Box>
  );
}
