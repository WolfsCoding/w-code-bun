export type Problem = { start: number; end: number; message: string; code: number };
export type Query = { kind: "check" | "complete" | "hover"; path: string; position: number };
export type Request = Query & { id: number; changes: [string, string | null][] };
export type Reply = { id: number; problems?: Problem[]; items?: string[]; info?: string };
