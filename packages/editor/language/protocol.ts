export type Problem = { start: number; end: number; message: string; code: number };
export type Query = {
  kind: "check" | "complete" | "hover" | "highlight";
  path: string;
  position: number;
};
export type Request = Query & { id: number; changes: [string, string | null][] };
export type Highlight = { start: number; end: number; write: boolean };
export type Reply = {
  id: number;
  problems?: Problem[];
  items?: string[];
  info?: string;
  highlights?: Highlight[];
};
