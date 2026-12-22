import type {
  CompletionDetail,
  CompletionList,
  FileEdits,
  Fix,
  FormatOptions,
  Highlight,
  Hover,
  Problem,
  Rename,
  SignatureHelp,
  Target,
  TextEdit,
} from "../protocol";
import type { ProjectFiles } from "../services";

// In these messages every path is absolute with forward slashes, the way the compiler names files.
export type Calls = {
  check: { call: {}; result: Problem[] };
  complete: { call: { position: number; trigger?: string }; result: CompletionList };
  resolve: { call: { position: number; data: unknown }; result: CompletionDetail };
  hover: { call: { position: number }; result: Hover };
  signature: { call: { position: number; trigger?: string }; result: SignatureHelp };
  definition: { call: { position: number }; result: Target[] };
  highlights: { call: { position: number }; result: Highlight[] };
  format: { call: {}; result: TextEdit[] };
  fixes: { call: { start: number; end: number }; result: Fix[] };
  renameAt: { call: { position: number }; result: Rename };
  rename: { call: { position: number; name: string }; result: FileEdits[] };
  closeTag: { call: { position: number }; result: string };
};
export type Call = { [K in keyof Calls]: { kind: K } & Calls[K]["call"] }[keyof Calls];
export type Request = Call & {
  id: number;
  path: string;
  workspace: {
    root: string;
    /** The root as the host names it. */
    hostRoot: string;
    caseSensitive: boolean;
    files?: ProjectFiles;
  };
  /** Open files whose text changed since the last request. Null closes one. */
  changes: [path: string, text: string | null][];
  /** Roots of workspaces to drop, with their open files and programs. */
  forget?: string[];
  format: FormatOptions;
  /** Look at the disk now, not at the next interval. */
  refresh?: boolean;
};
export type Reply = { id: number; result?: unknown };
