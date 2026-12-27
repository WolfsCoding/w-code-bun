import { useState } from "react";
import type { PreviewFile } from "@w-code/contracts";
import { nameOf } from "../../app/state";
import { Grid } from "../TablePreview";
import type { PreviewKind } from "../kinds";
import { sizeOf } from "../previewFile";
import { listArchive } from "./archive";
import { BookPreview } from "./BookPreview";
import { DocumentPage } from "./DocumentPage";
import { readDocx } from "./docx";
import { readEpub } from "./epub";
import { readOdp, readOds, readOdt } from "./odf";
import { openPackage } from "./package";
import { readPptx } from "./pptx";
import { readRtf } from "./rtf";
import { openSqlite } from "./sqlite";
import { useFile, useLoad } from "./useLoad";
import { readXlsx } from "./xlsx";

const Message = ({ children }: { children: React.ReactNode }) => (
  <div className="welcome">{children}</div>
);

type Sheet = { name: string; load: () => Promise<Omit<Parameters<typeof Grid>[0], "label">> };
function Sheets({ sheets, empty }: { sheets: Sheet[]; empty: string }) {
  const [chosen, choose] = useState(0);
  const sheet = sheets[chosen] ?? sheets[0];
  const { value, error } = useLoad(sheet, async () => sheet && { sheet, ...(await sheet.load()) });
  if (!sheet) return <Message>{empty}</Message>;
  return (
    <>
      <div className="row preview-tabs" role="tablist" aria-label="Sheets">
        {sheets.map((item, i) => (
          <button key={i} role="tab" aria-selected={item === sheet} onClick={() => choose(i)}>
            {item.name}
          </button>
        ))}
      </div>
      <div className="fill">
        {error ? (
          <Message>{error}</Message>
        ) : value?.sheet !== sheet ? (
          <Message>Opening preview…</Message>
        ) : !value.columns ? (
          <Message>This sheet is empty.</Message>
        ) : (
          <Grid key={chosen} {...value} label={"Preview of " + sheet.name} />
        )}
      </div>
    </>
  );
}

const maxRows = 10_000;
function SqlitePreview({ file }: { file: PreviewFile }) {
  const { value, error } = useFile(file, async (source) => {
    const { tables, pending } = await openSqlite(source);
    return tables.map(({ name, columns, rows }) => ({
      name,
      load: async () => {
        const { rows: found, more } = await rows(maxRows);
        const notes = [
          more && "The table is longer. These are its first rows.",
          pending && "An app that is using this file may hold newer changes.",
        ];
        return {
          head: columns,
          rows: found,
          columns: columns.length,
          note: notes.filter((note) => note).join(" "),
        };
      },
    }));
  });
  if (error) return <Message>{error}</Message>;
  if (!value) return <Message>Opening preview…</Message>;
  return <Sheets sheets={value} empty="This database has no tables." />;
}

const head = ["Name", "Size", "Modified"];
function ArchivePreview({ file, path }: { file: PreviewFile; path: string }) {
  const { value, error } = useFile(file, async (source) =>
    (await listArchive(source, nameOf(path)))
      .filter((entry) => !entry.folder)
      .map(({ path, size, modified }) => [path, sizeOf(size), modified?.toLocaleString("en-US") ?? ""]),
  );
  if (error) return <Message>{error}</Message>;
  if (!value) return <Message>Opening preview…</Message>;
  if (!value.length) return <Message>This archive is empty.</Message>;
  const summary = value.length.toLocaleString("en-US") + (value.length === 1 ? " file" : " files");
  return <Grid head={head} rows={value} columns={3} label="Archive contents" summary={summary} />;
}

const extension = (path: string) => path.slice(path.lastIndexOf(".") + 1).toLowerCase();

function WorkbookPreview({ file, path }: { file: PreviewFile; path: string }) {
  const { value, error } = useFile(file, async (source) => {
    const content = await openPackage(source);
    return extension(path) === "ods" ? readOds(content) : readXlsx(content);
  });
  if (error) return <Message>{error}</Message>;
  if (!value) return <Message>Opening preview…</Message>;
  return <Sheets sheets={value} empty="This workbook has no sheets." />;
}

const noPictures = async () => undefined;
function DocumentPreview({ file, path }: { file: PreviewFile; path: string }) {
  const { value, error } = useFile(file, async (source) => {
    const type = extension(path);
    if (type === "rtf") {
      if (source.size > 30 * 1024 * 1024) throw Error("Rich Text previews are limited to 30 MB.");
      const text = new TextDecoder("latin1").decode(await source.read(0, source.size));
      return { blocks: readRtf(text), picture: noPictures };
    }
    const content = await openPackage(source);
    const read =
      type === "odt" ? readOdt : type === "odp" ? readOdp : /^p/.test(type) ? readPptx : readDocx;
    return { blocks: await read(content), picture: content.picture };
  });
  if (error) return <Message>{error}</Message>;
  if (!value) return <Message>Opening preview…</Message>;
  const note =
    extension(path) === "rtf"
      ? "Text only. Pictures and layout are not shown."
      : "Text and images. Layout and embedded objects may differ from the original.";
  return <DocumentPage {...value} note={note} />;
}

function EpubPreview({ file }: { file: PreviewFile }) {
  const { value, error } = useFile(file, async (source) => {
    const content = await openPackage(source);
    return { file: content, book: await readEpub(content) };
  });
  if (error) return <Message>{error}</Message>;
  if (!value) return <Message>Opening preview…</Message>;
  if (!value.book.chapters.length) return <Message>This book is empty.</Message>;
  return <BookPreview {...value} />;
}

const viewers: Partial<Record<PreviewKind, typeof ArchivePreview>> = {
  archive: ArchivePreview,
  sqlite: SqlitePreview,
  workbook: WorkbookPreview,
  document: DocumentPreview,
  book: EpubPreview,
};
/** The formats that need a reader of their own. This part of the app loads with the first of them. */
export default function PackedFile({
  kind,
  ...props
}: {
  file: PreviewFile;
  path: string;
  kind: PreviewKind;
}) {
  const Viewer = viewers[kind];
  return Viewer && <Viewer {...props} />;
}
