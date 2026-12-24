// Follows T3 Code's ProjectFaviconPickerDialog: the image files of the project, by name.
import type { Project } from "../../../packages/protocol";
import { callIn } from "../app/api";
import type { Dialog, Picked } from "../ui/dialogs";
import { FileIcon } from "../explorer/FileIcon";
import { nameOf } from "../app/state";
import { matchImages } from "./model";
import { useProjectImage } from "./ProjectIcon";

function Thumbnail({ id, path }: { id: string; path: string }) {
  const image = useProjectImage(id, path);
  return image ? <img className="pj-thumb" alt="" src={image} /> : <FileIcon path={path} />;
}

/** Asks for an image in the project folder. The listing is read once per opening. */
export function imageDialog(project: Project, save: (path: string) => void): Dialog {
  let files: { paths: string[]; error?: string } | undefined;
  const loading = callIn(project.root, "files").then(
    (result) => (files = result),
    (error: Error) => (files = { paths: [], error: error.message }),
  );
  const picked = (query: string): Picked => ({
    picks: matchImages(files?.paths ?? [], query).map((path) => ({
      label: nameOf(path),
      description: path,
      icon: <Thumbnail id={project.id} path={path} />,
      open: () => save(path),
    })),
    note: files ? files.error && "Files unavailable: " + files.error : "Indexing project files…",
  });
  return {
    title: "Choose project icon file",
    placeholder: "Search image files",
    items: [],
    pick: (query) =>
      files ? picked(query) : { ...picked(query), pending: loading.then(() => picked(query)) },
  };
}
