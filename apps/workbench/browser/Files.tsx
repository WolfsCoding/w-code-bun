import { useRef, useState } from "react";
import { FileDown, FileUp, X } from "lucide-react";
import { formatBytes } from "../../../packages/diagnostics";
import type { BrowserTab, Download, FileRequest } from "../../../packages/browser/types";
import { browserDownload, copyToHost } from "../app/api";
import { browser } from "./client";

type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;

/** False when the user closed the dialog without a place. */
async function save({ id, name }: Download) {
  const { showSaveFilePicker } = window as { showSaveFilePicker?: SavePicker };
  if (!showSaveFilePicker) {
    // Firefox and Safari ask, or not, by their own setting.
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await (await browserDownload(id)).blob());
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    return true;
  }
  let place: FileSystemFileHandle;
  try {
    place = await showSaveFilePicker({ suggestedName: name });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return false;
    throw error;
  }
  const { body } = await browserDownload(id);
  await body!.pipeTo(await place.createWritable());
  return true;
}
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What the pages of a thread sent. Each file waits here until the user says where it goes. */
export function Downloads({ downloads }: { downloads: Download[] }) {
  if (!downloads.length) return null;
  return (
    <div className="wb-downloads" role="group" aria-label="Downloads">
      {downloads.map((download) => (
        <DownloadRow key={download.id} download={download} />
      ))}
    </div>
  );
}
function DownloadRow({ download }: { download: Download }) {
  const { id, name, site, size, received, state } = download;
  const [saving, setSaving] = useState(false);
  const [error, fail] = useState("");
  const drop = () => browser.send({ type: "dropDownload", id });
  const progress =
    state === "failed"
      ? "Did not finish"
      : state === "done"
        ? formatBytes(size || received)
        : size
          ? `${Math.floor((received / size) * 100)}% of ${formatBytes(size)}`
          : formatBytes(received);
  return (
    <div className="wb-bar wb-saved" role="status">
      <FileDown />
      <span className="fill clip" data-tip={site ? `${name} from ${site}` : name}>
        {name} <small>{error || progress}</small>
      </span>
      {state === "done" && (
        <button
          disabled={saving}
          onClick={() => {
            setSaving(true);
            fail("");
            save(download)
              .then((saved) => saved && drop())
              .catch((error) => fail(messageOf(error)))
              .finally(() => setSaving(false));
          }}
        >
          {saving ? "Saving…" : "Save as…"}
        </button>
      )}
      <button
        data-tip
        aria-label={(state === "running" ? "Cancel " : "Discard ") + name}
        disabled={saving}
        onClick={drop}
      >
        <X />
      </button>
    </div>
  );
}

/** Answers a file field of the page. */
export function ChooseFiles({ tab, request }: { tab: BrowserTab; request: FileRequest }) {
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  const [copying, setCopying] = useState(false);
  const answer = (paths: string[]) => browser.send({ type: "files", tab: tab.id, paths });
  async function send(files: File[]) {
    if (!files.length) return;
    setCopying(true);
    try {
      const total = files.reduce((sum, file) => sum + file.size, 0);
      let copied = 0;
      const paths: string[] = [];
      for (const file of files)
        paths.push(
          await copyToHost(file, (bytes) => {
            copied += bytes;
            if (total) setStatus(`Copying ${Math.floor((copied / total) * 100)}%`);
          }),
        );
      answer(paths);
    } catch (error) {
      setStatus(messageOf(error));
    }
    setCopying(false);
  }
  return (
    <div className="wb-bar wb-saved" role="status">
      <FileUp />
      <span className="fill clip">
        {status || (request.multiple ? "The page asks for files" : "The page asks for a file")}
      </span>
      <input
        ref={input}
        type="file"
        hidden
        aria-label="Files for the page"
        multiple={request.multiple}
        accept={request.accept}
        onChange={(e) => {
          void send([...e.currentTarget.files!]);
          e.currentTarget.value = "";
        }}
      />
      <button disabled={copying} onClick={() => input.current!.click()}>
        {request.multiple ? "Choose files…" : "Choose a file…"}
      </button>
      <button data-tip aria-label="Give the page no file" disabled={copying} onClick={() => answer([])}>
        <X />
      </button>
    </div>
  );
}
