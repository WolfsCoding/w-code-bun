import * as electrobun from "electrobun/main/utils";
import { dirname, join } from "node:path";

type Folder = NonNullable<Parameters<typeof electrobun.openFileDialog>[0]>;
type Box = electrobun.MessageBoxOptions;

// Electrobun's dialogs are native calls that return once the user answered. The thread they are
// made on does nothing else until then, and the app's own thread also runs the host with every
// agent. A worker shares the loaded library, so it can wait instead.
const source = `
import { dlopen } from "bun:ffi";
let core;
const text = (value) => Buffer.from(value + "\\0");
self.onmessage = ({ data: { id, library, name, args } }) => {
  try {
    core ??= dlopen(library, {
      openFileDialog: { args: ["cstring", "cstring", "int", "int", "int"], returns: "cstring" },
      showMessageBox: {
        args: ["cstring", "cstring", "cstring", "cstring", "cstring", "int", "int"],
        returns: "int",
      },
    }).symbols;
    const answer = core[name](...args.map((arg) => (typeof arg === "string" ? text(arg) : arg)));
    postMessage({ id, answer: typeof answer === "number" ? answer : String(answer ?? "") });
  } catch (error) {
    postMessage({ id, error: String(error) });
  }
};`;

type Answer = { id: number; answer?: string | number; error?: string };
const waiting = new Map<number, PromiseWithResolvers<string | number>>();
let last = 0;
let worker: Worker | undefined;
function open() {
  const url = URL.createObjectURL(new Blob([source], { type: "application/typescript" }));
  const opened = new Worker(url);
  (opened as Bun.Worker).unref();
  opened.onmessage = ({ data: { id, answer, error } }: MessageEvent<Answer>) => {
    const call = waiting.get(id);
    waiting.delete(id);
    if (answer === undefined) call?.reject(Error(error));
    else call?.resolve(answer);
  };
  opened.onerror = ({ message }) => {
    worker = undefined;
    for (const call of waiting.values()) call.reject(Error(message));
    waiting.clear();
  };
  return opened;
}
function ask(name: string, args: (string | number)[]) {
  const id = ++last;
  const call = Promise.withResolvers<string | number>();
  waiting.set(id, call);
  worker ??= open();
  const library = join(dirname(process.execPath), "ElectrobunCore.dll");
  worker.postMessage({ id, library, name, args });
  return call.promise;
}

export async function openFolderDialog(startingFolder: string): Promise<string | undefined> {
  const options: Folder = {
    startingFolder,
    canChooseFiles: false,
    canChooseDirectory: true,
    allowsMultipleSelection: false,
  };
  if (process.platform !== "win32") return (await electrobun.openFileDialog(options))[0] || undefined;
  const paths = String(await ask("openFileDialog", [startingFolder, "*", 0, 1, 0]));
  return (paths && (JSON.parse(paths) as string[])[0]) || undefined;
}

export async function showMessageBox(box: Box): Promise<electrobun.MessageBoxResponse> {
  if (process.platform !== "win32") return electrobun.showMessageBox(box);
  const { type = "info", title = "", message = "", detail = "", buttons = ["OK"] } = box;
  const { defaultId = 0, cancelId = -1 } = box;
  const texts = [type, title, message, detail, buttons.join(",")];
  // Without an answer the window could never be closed.
  return ask("showMessageBox", [...texts, defaultId, cancelId]).then(
    (response) => ({ response: Number(response) }),
    () => electrobun.showMessageBox(box),
  );
}
