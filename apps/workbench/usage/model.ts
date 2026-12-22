import type {
  Project,
  Provider,
  ProviderLimits,
  Thread,
  TokenUsage,
  UsageRecord,
  UsageWindow,
} from "../../../packages/protocol";

export const ranges = [
  ["1", "Past 24h"],
  ["7", "7 days"],
  ["30", "30 days"],
  ["90", "90 days"],
  ["all", "All time"],
] as const;
export type Range = (typeof ranges)[number][0];
export const providers: Provider[] = ["codex", "claude"];
export const providerNames: Record<Provider, string> = { codex: "Codex", claude: "Claude Code" };

/** A turn's usage. One without a time comes from a message saved before turns were dated. */
export type Entry = TokenUsage & {
  thread: string;
  provider: Provider;
  model: string;
  time?: number;
  kind?: UsageRecord["kind"];
};
export type Tokens = {
  total: number;
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  turns: number;
  /** Calls that wrote a title or a commit message. They are no turns. */
  texts: number;
};
export type Summary = {
  resolution: "hour" | "day";
  buckets: { start: number; total: number; byProvider: Record<Provider, number> }[];
  totals: Tokens;
  providers: (Tokens & { provider: Provider })[];
  models: (Tokens & { provider: Provider; model: string })[];
  /** Listed projects by tokens. Usage of deleted threads and removed projects comes last, without an id. */
  projects: {
    id?: string;
    name: string;
    /** Its threads cannot be opened until it is restored. */
    archived?: true;
    total: number;
    turns: number;
    threads: { id: string; title: string; provider: Provider; total: number; turns: number }[];
  }[];
  /** Titles and commit messages by tokens. They belong to no thread's row. */
  texts: { kind: NonNullable<Entry["kind"]>; total: number; count: number }[];
  /** Tokens of turns without a time. They count in All time and in no other range. */
  undated: number;
  /** Counts a Claude turn of a build that saved its input without the cached part. */
  uncached: boolean;
};

/**
 * The host's records, and the usage of saved messages it has no record of: a turn still
 * running, or one from a profile older than the journal.
 */
export function entries(records: UsageRecord[], threads: Thread[]): Entry[] {
  const known = new Set(records.map((record) => record.turn));
  const all: Entry[] = [...records];
  // A fork starts with a copy of its parent's messages, so the parent claims them first.
  for (const thread of threads.toSorted((a, b) => Number(!!a.parent) - Number(!!b.parent)))
    for (const message of thread.messages) {
      if (message.role !== "assistant" || !message.usage) continue;
      if (message.turnId ? known.has(message.turnId) : thread.parent) continue;
      if (message.turnId) known.add(message.turnId);
      all.push({
        ...message.usage,
        thread: thread.id,
        provider: thread.provider,
        model: message.usage.model ?? "",
        time: message.finishedAt ?? message.createdAt,
      });
    }
  return all;
}

export const projectLabel = ({ name, archived }: Pick<Project, "name" | "archived">) =>
  archived ? name + " (archived)" : name;

const empty = (): Tokens => ({
  total: 0,
  input: 0,
  cachedInput: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
  turns: 0,
  texts: 0,
});
function add(sum: Tokens, usage: Entry) {
  sum.total += usage.input + usage.output;
  sum.input += usage.input;
  sum.cachedInput += usage.cachedInput ?? 0;
  sum.cacheWrite += usage.cacheWrite ?? 0;
  sum.output += usage.output;
  sum.reasoning += usage.reasoning ?? 0;
  if (usage.kind) sum.texts++;
  else sum.turns++;
}
const byTotal = (a: { total: number }, b: { total: number }) => b.total - a.total;

function startOf(time: number, resolution: Summary["resolution"]) {
  const date = new Date(time);
  if (resolution === "hour") date.setMinutes(0, 0, 0);
  else date.setHours(0, 0, 0, 0);
  return date.getTime();
}
// Steps in local time, so a day stays a calendar day across a clock change.
function step(start: number, resolution: Summary["resolution"], count: number) {
  const date = new Date(start);
  if (resolution === "hour") date.setHours(date.getHours() + count);
  else date.setDate(date.getDate() + count);
  return date.getTime();
}

export function summarize(
  all: Entry[],
  options: {
    range: Range;
    now: number;
    threads: Thread[];
    projects: Project[];
    project?: string;
    provider?: Provider;
  },
): Summary {
  const { range, now } = options;
  const resolution = range === "1" ? "hour" : "day";
  const threads = new Map(options.threads.map((thread) => [thread.id, thread]));
  const listed = new Map(options.projects.map((project) => [project.id, project]));
  const home = (entry: Entry) => {
    const project = threads.get(entry.thread)?.project;
    return project !== undefined && listed.has(project) ? project : undefined;
  };
  const matching = all.filter(
    (entry) =>
      (options.project === undefined || home(entry) === options.project) &&
      (options.provider === undefined || entry.provider === options.provider),
  );
  const last = startOf(now, resolution);
  // All time starts at the first dated turn and shows a week at least.
  const first =
    range === "all"
      ? matching.reduce(
          (min, entry) => (entry.time === undefined ? min : Math.min(min, startOf(entry.time, "day"))),
          step(last, "day", -6),
        )
      : step(last, resolution, 1 - (range === "1" ? 24 : Number(range)));
  const buckets: Summary["buckets"] = [];
  for (let start = first; start <= last; start = step(start, resolution, 1))
    buckets.push({ start, total: 0, byProvider: { codex: 0, claude: 0 } });
  const at = new Map(buckets.map((bucket) => [bucket.start, bucket]));

  const totals = empty();
  const perProvider = new Map<Provider, Summary["providers"][number]>();
  const perModel = new Map<string, Summary["models"][number]>();
  const perProject = new Map<string | undefined, Summary["projects"][number]>();
  const perThread = new Map<string, Summary["projects"][number]["threads"][number]>();
  const perKind = new Map<string, Summary["texts"][number]>();
  let undated = 0;
  let uncached = false;
  for (const entry of matching) {
    const tokens = entry.input + entry.output;
    if (entry.time === undefined) undated += tokens;
    if (range !== "all" && (entry.time === undefined || entry.time < first)) continue;
    add(totals, entry);
    // Those builds saved no model either. Later ones always have it from Claude.
    if (entry.provider === "claude" && !entry.model && !entry.cachedInput && !entry.cacheWrite)
      uncached = true;
    const bucket = entry.time === undefined ? undefined : at.get(startOf(entry.time, resolution));
    if (bucket) {
      bucket.total += tokens;
      bucket.byProvider[entry.provider] += tokens;
    }
    const { provider, model } = entry;
    if (!perProvider.has(provider)) perProvider.set(provider, { ...empty(), provider });
    add(perProvider.get(provider)!, entry);
    const key = provider + "\n" + model;
    if (!perModel.has(key)) perModel.set(key, { ...empty(), provider, model });
    add(perModel.get(key)!, entry);

    const { kind } = entry;
    if (kind) {
      const row = perKind.get(kind) ?? { kind, total: 0, count: 0 };
      perKind.set(kind, { kind, total: row.total + tokens, count: row.count + 1 });
      continue;
    }
    const id = home(entry);
    const owner = id === undefined ? undefined : listed.get(id);
    if (!perProject.has(id))
      perProject.set(id, {
        id,
        name: owner ? projectLabel(owner) : "Deleted threads and removed projects",
        archived: owner?.archived,
        total: 0,
        turns: 0,
        threads: [],
      });
    const project = perProject.get(id)!;
    project.total += tokens;
    project.turns++;
    const thread = id === undefined ? undefined : threads.get(entry.thread);
    if (!thread) continue;
    let row = perThread.get(thread.id);
    if (!row) {
      row = { id: thread.id, title: thread.title, provider: thread.provider, total: 0, turns: 0 };
      perThread.set(thread.id, row);
      project.threads.push(row);
    }
    row.total += tokens;
    row.turns++;
  }
  const projects = [...perProject.values()].sort(
    (a, b) => Number(a.id === undefined) - Number(b.id === undefined) || byTotal(a, b),
  );
  for (const project of projects) project.threads.sort(byTotal);
  return {
    resolution,
    buckets,
    totals,
    providers: [...perProvider.values()].sort(byTotal),
    models: [...perModel.values()].sort(byTotal),
    projects,
    texts: [...perKind.values()].sort(byTotal),
    undated,
    uncached,
  };
}

/** The parts of a total, in the order T3 draws them. Input here is what no cache served. */
export function tokenTypes(tokens: Tokens): { label: string; value: number }[] {
  return [
    { label: "Input", value: Math.max(0, tokens.input - tokens.cachedInput - tokens.cacheWrite) },
    { label: "Cache read", value: tokens.cachedInput },
    { label: "Cache write", value: tokens.cacheWrite },
    { label: "Thinking", value: tokens.reasoning },
    {
      label: tokens.reasoning > 0 ? "Other output" : "Output",
      value: Math.max(0, tokens.output - tokens.reasoning),
    },
  ];
}

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
export const formatTokens = (value: number) => compact.format(value);
export const formatPercent = (share: number) =>
  share > 0 && share < 0.01 ? "<1%" : Math.round(share * 100) + "%";
export const plural = (count: number, noun: string) =>
  count.toLocaleString() + " " + noun + (count === 1 ? "" : "s");

/** Axis steps of 1, 2 or 5 times a power of ten that cover the peak in about `count` steps. */
export function scale(peak: number, count = 4) {
  if (peak <= 0) return { max: 0, ticks: [0] };
  const raw = peak / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / magnitude;
  const size = Math.max(1, (unit > 5 ? 10 : unit > 2 ? 5 : unit > 1 ? 2 : 1) * magnitude);
  const max = Math.ceil(peak / size) * size;
  return { max, ticks: Array.from({ length: Math.round(max / size) + 1 }, (_, i) => i * size) };
}

const short: Record<Provider, string> = { codex: "Codex", claude: "Claude" };
/** The rail's ring: the window closest to its limit across the providers, or no value at all. */
export function ring(limits: ProviderLimits[] = []): { label: string; percent?: number } {
  let top: { provider: Provider; window: UsageWindow } | undefined;
  for (const item of limits)
    for (const window of "windows" in item ? item.windows : [])
      if (!top || window.usedPercent > top.window.usedPercent) top = { provider: item.provider, window };
  if (!top) return { label: "Usage" };
  const { label, usedPercent } = top.window;
  const used = 100 - Math.round(100 - usedPercent);
  return {
    label: `Usage · ${short[top.provider]} ${label[0].toLowerCase()}${label.slice(1)} ${used}% used`,
    percent: usedPercent,
  };
}

/** What is left of a window, and where the allowance would stand if it were spent evenly. */
export function allowance(
  window: UsageWindow,
  now: number,
): { left: number; resets?: string; timeLeft?: number } {
  const left = Math.round(100 - window.usedPercent);
  if (window.resetsAt === undefined) return { left };
  const minutes = Math.max(0, Math.ceil((window.resetsAt - now) / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const resets =
    minutes === 0
      ? "resets now"
      : "resets in " +
        (days ? days + "d " + hours + "h" : hours ? hours + "h " + (minutes % 60) + "m" : minutes + "m");
  return {
    left,
    resets,
    ...(window.minutes ? { timeLeft: Math.min(100, Math.round((minutes / window.minutes) * 100)) } : {}),
  };
}
