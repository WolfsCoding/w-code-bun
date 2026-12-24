import { useEffect, useState } from "react";
import type { PreviewFile } from "../../../../packages/protocol";
import { fileSource, type Source } from "./source";

type Loaded<T> = { value?: T; error?: string };

/** Runs `load` again when `key` changes, and keeps the last result until the next one is there. */
export function useLoad<T>(key: unknown, load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [state, set] = useState<Loaded<T>>({});
  useEffect(() => {
    const stop = new AbortController();
    load(stop.signal).then(
      (value) => stop.signal.aborted || set({ value }),
      (error) => stop.signal.aborted || set({ error: (error as Error).message }),
    );
    return () => stop.abort();
  }, [key]);
  return state;
}
/** Reads a file with one of the readers in this folder. */
export const useFile = <T>(file: PreviewFile, read: (source: Source) => Promise<T>) =>
  useLoad(file.url, async (signal) => read(fileSource(file, signal)));
