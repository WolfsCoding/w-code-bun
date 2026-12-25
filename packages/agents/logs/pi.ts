import type { LineReader } from "../sessionLogs";
import { count, record, splitUsage, text } from "./values";

/** Follows parseRecord in T3 Code's provider-pi usage.ts. */
export const pi: LineReader = {
  files: "**/*.jsonl",
  markers: ['"usage"', '"session"'],
  line(value, state) {
    const line = record(value);
    if (line.type === "session") {
      state.session = text(line.id);
      state.folder = text(line.cwd);
      return [];
    }
    const message = record(line.message);
    const spoken = line.type === "message";
    if (spoken && message.role !== "assistant" && message.role !== "toolResult") return [];
    if (!spoken && !["usage", "compaction", "branch_summary"].includes(text(line.type))) return [];
    const source = spoken ? message : line;
    const raw = record(source.usage);
    const usage = splitUsage({
      fresh: count(raw.input),
      cachedInput: count(raw.cacheRead),
      cacheWrite: count(raw.cacheWrite),
      output: count(raw.output),
      reasoning: count(raw.reasoning),
    });
    const time = Date.parse(text(line.timestamp));
    if (!usage || Number.isNaN(time)) return [];
    // A tool's result and a summary do not say which model wrote them.
    const model = text(source.responseModel) || text(source.model) || "Tools and summaries";
    return [
      {
        // A fork keeps the IDs and times it copies. The IDs are short, so they repeat elsewhere.
        key: ["pi", text(line.id), time, model].join(":"),
        session: state.session ?? "",
        folder: state.folder ?? "",
        model,
        time,
        usage,
      },
    ];
  },
};
