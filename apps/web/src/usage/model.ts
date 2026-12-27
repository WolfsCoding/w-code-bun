import { usageAgents, usageNames } from "@w-code/agents/usageAgents";
import { countedAs, type OwnPrices } from "@w-code/preferences/prices";
import type {
  LoggedUsage,
  ModelPrice,
  Project,
  ProviderLimits,
  Thread,
  TokenUsage,
  UsageAgent,
  UsageRecord,
  UsageWindow,
} from "@w-code/contracts";

export const ranges = [
  ["1", "Past 24h"],
  ["7", "7 days"],
  ["30", "30 days"],
  ["90", "90 days"],
  ["all", "All time"],
] as const;
export type Range = (typeof ranges)[number][0];
export { usageAgents as providers, usageNames as providerNames };

/** A turn's usage. One without a time comes from a message saved before turns were dated. */
export type Entry = TokenUsage & {
  thread: string;
  provider: UsageAgent;
  model: string;
  time?: number;
  kind?: UsageRecord["kind"];
  /** Set on usage read from a session's log. Several requests can share an entry, so it is no turn. */
  log?: { session: string; folder: string };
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
  /** US dollars. Tokens of a model without a price are in `unpriced` instead. */
  cost: number;
  costs: { input: number; cacheRead: number; cacheWrite: number; output: number };
  /** What the cache reads would have cost more as plain input. */
  saved: number;
  unpriced: number;
};
export type Row = Pick<Tokens, "total" | "cost" | "unpriced">;
/** What rows are ranked and drawn by. */
export type Metric = "cost" | "tokens";
export type Bucket = Row & { start: number; byProvider: Record<UsageAgent, Row> };
export type Summary = {
  resolution: "hour" | "day";
  buckets: Bucket[];
  totals: Tokens;
  /** Sessions run outside W Code, each counted once. */
  sessions: number;
  providers: (Tokens & { provider: UsageAgent; sessions: number })[];
  models: (Tokens & { provider: UsageAgent; model: string })[];
  /** Listed projects by tokens. What belongs to none of them comes last, without an id. */
  projects: (Row & {
    id?: string;
    name: string;
    /** Its threads cannot be opened until it is restored. */
    archived?: true;
    threads: (Row & {
      id: string;
      title: string;
      provider: UsageAgent;
      /** All sessions one CLI ran in the project outside W Code. There is no thread to open. */
      outside?: true;
    })[];
  })[];
  /** Titles and commit messages by tokens. They belong to no thread's row. */
  texts: (Row & { kind: NonNullable<Entry["kind"]>; count: number })[];
  /** Tokens of turns without a time. They count in All time and in no other range. */
  undated: number;
  /** Counts a Claude turn of a build that saved its input without the cached part. */
  uncached: boolean;
};

/**
 * The host's records, and the usage of saved messages it has no record of: a turn still
 * running, or one from a profile older than the journal. Then what the logs of other sessions
 * hold.
 */
export function entries(records: UsageRecord[], threads: Thread[], logged?: LoggedUsage): Entry[] {
  const known = new Set(records.map((record) => record.turn));
  const all: Entry[] = [...records];
  // The host cannot tell that a message without a record is counted here. Its session's log
  // holds the same usage.
  const counted = new Map<string, number>();
  // A fork starts with a copy of its parent's messages, so the parent claims them first.
  for (const thread of threads.toSorted((a, b) => Number(!!a.parent) - Number(!!b.parent)))
    for (const message of thread.messages) {
      if (message.role !== "assistant" || !message.usage) continue;
      if (message.turnId ? known.has(message.turnId) : thread.parent) continue;
      if (message.turnId) known.add(message.turnId);
      const time = message.finishedAt ?? message.createdAt;
      if (thread.sessionId)
        counted.set(thread.sessionId, Math.max(counted.get(thread.sessionId) ?? 0, time ?? Infinity));
      all.push({
        ...message.usage,
        thread: thread.id,
        provider: thread.provider,
        model: message.usage.model ?? "",
        time,
      });
    }
  for (const { session, thread = "", ...usage } of logged?.rows ?? []) {
    const { id, provider, folder } = logged!.sessions[session];
    if (usage.time <= (counted.get(id) ?? 0)) continue;
    all.push({ ...usage, thread, provider, log: { session: id, folder } });
  }
  return all;
}

/** What is left once the user's hidden models are gone, under the models the rest counts as. */
export function mapped(all: Entry[], { hidden, prices }: { hidden: string[]; prices: OwnPrices }) {
  const left = new Set(hidden);
  return all.flatMap((entry) =>
    left.has(entry.model) ? [] : [{ ...entry, model: countedAs(prices, entry.model) }],
  );
}

const slashes = (path: string) => {
  const plain = path.replaceAll("\\", "/").replace(/\/$/, "");
  return /^[a-z]:|^\/\//i.test(plain) ? plain.toLowerCase() : plain;
};
/** Finds the project a folder is in, or whose thread has it as its worktree. The closest wins. */
function projectOf(projects: Project[], threads: Thread[]) {
  const roots = [
    ...projects.map(({ id, root }) => ({ id, root: slashes(root) })),
    ...threads.flatMap(({ project, worktree }) =>
      worktree ? [{ id: project, root: slashes(worktree) }] : [],
    ),
  ].sort((a, b) => b.root.length - a.root.length);
  const known = new Map<string, string | undefined>();
  return (folder: string) => {
    if (!known.has(folder)) {
      const path = slashes(folder);
      known.set(folder, roots.find(({ root }) => path === root || path.startsWith(root + "/"))?.id);
    }
    return known.get(folder);
  };
}

export const projectLabel = ({ name, archived }: Pick<Project, "name" | "archived">) =>
  archived ? name + " (archived)" : name;

const none = (): Row => ({ total: 0, cost: 0, unpriced: 0 });
const perId = <Value>(make: () => Value) =>
  Object.fromEntries(usageAgents.map((id) => [id, make()])) as Record<UsageAgent, Value>;
const empty = (): Tokens => ({
  ...none(),
  input: 0,
  cachedInput: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
  turns: 0,
  texts: 0,
  costs: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
  saved: 0,
});
function costsOf(usage: Entry, price: ModelPrice) {
  const { input, output, cachedInput = 0, cacheWrite = 0 } = usage;
  return {
    input: Math.max(0, input - cachedInput - cacheWrite) * price.input,
    cacheRead: cachedInput * price.cacheRead,
    cacheWrite: cacheWrite * price.cacheWrite,
    output: output * price.output,
  };
}
const sumOf = (costs: Tokens["costs"]) =>
  costs.input + costs.cacheRead + costs.cacheWrite + costs.output;
function add(sum: Tokens, usage: Entry, price: ModelPrice | undefined) {
  if (price) {
    const costs = costsOf(usage, price);
    sum.cost += sumOf(costs);
    sum.costs.input += costs.input;
    sum.costs.cacheRead += costs.cacheRead;
    sum.costs.cacheWrite += costs.cacheWrite;
    sum.costs.output += costs.output;
    sum.saved += (usage.cachedInput ?? 0) * (price.input - price.cacheRead);
  } else sum.unpriced += usage.input + usage.output;
  sum.total += usage.input + usage.output;
  sum.input += usage.input;
  sum.cachedInput += usage.cachedInput ?? 0;
  sum.cacheWrite += usage.cacheWrite ?? 0;
  sum.output += usage.output;
  sum.reasoning += usage.reasoning ?? 0;
  if (usage.kind) sum.texts++;
  else if (!usage.log) sum.turns++;
}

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
    provider?: UsageAgent;
    metric?: Metric;
    prices?: Record<string, ModelPrice>;
  },
): Summary {
  const { range, now } = options;
  const resolution = range === "1" ? "hour" : "day";
  const threads = new Map(options.threads.map((thread) => [thread.id, thread]));
  const listed = new Map(options.projects.map((project) => [project.id, project]));
  const holder = projectOf(options.projects, options.threads);
  // A row of a log without a thread was used outside W Code.
  const outside = (entry: Entry) => (entry.thread ? undefined : entry.log);
  const home = (entry: Entry) => {
    const log = outside(entry);
    const project = log ? holder(log.folder) : threads.get(entry.thread)?.project;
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
    buckets.push({
      start,
      ...none(),
      byProvider: perId(none),
    });
  const at = new Map(buckets.map((bucket) => [bucket.start, bucket]));

  const totals = empty();
  const perProvider = new Map<UsageAgent, Summary["providers"][number]>();
  const perModel = new Map<string, Summary["models"][number]>();
  const perProject = new Map<string | undefined, Summary["projects"][number]>();
  const perThread = new Map<string, Summary["projects"][number]["threads"][number]>();
  const perKind = new Map<string, Summary["texts"][number]>();
  const sessions = perId(() => new Set<string>());
  let undated = 0;
  let uncached = false;
  for (const entry of matching) {
    const tokens = entry.input + entry.output;
    if (entry.time === undefined) undated += tokens;
    if (range !== "all" && (entry.time === undefined || entry.time < first)) continue;
    const price = options.prices?.[entry.model];
    const cost = price ? sumOf(costsOf(entry, price)) : 0;
    const count = (row: Row) => {
      row.total += tokens;
      row.cost += cost;
      if (!price) row.unpriced += tokens;
    };
    add(totals, entry, price);
    // Those builds saved no model either. Later ones always have it from Claude.
    if (entry.provider === "claude" && !entry.model && !entry.cachedInput && !entry.cacheWrite)
      uncached = true;
    const bucket = entry.time === undefined ? undefined : at.get(startOf(entry.time, resolution));
    if (bucket) {
      count(bucket);
      count(bucket.byProvider[entry.provider]);
    }
    const { provider, model } = entry;
    if (!perProvider.has(provider)) perProvider.set(provider, { ...empty(), provider, sessions: 0 });
    add(perProvider.get(provider)!, entry, price);
    const log = outside(entry);
    if (log) sessions[provider].add(log.session);
    const key = provider + "\n" + model;
    if (!perModel.has(key)) perModel.set(key, { ...empty(), provider, model });
    add(perModel.get(key)!, entry, price);

    const { kind } = entry;
    if (kind) {
      const row = perKind.get(kind) ?? { ...none(), kind, count: 0 };
      count(row);
      row.count++;
      perKind.set(kind, row);
      continue;
    }
    const id = home(entry);
    const owner = id === undefined ? undefined : listed.get(id);
    const group = id ?? (log ? "outside" : undefined);
    if (!perProject.has(group))
      perProject.set(group, {
        id,
        name: owner
          ? projectLabel(owner)
          : log
            ? "Outside W Code, in other folders"
            : "Deleted threads and removed projects",
        archived: owner?.archived,
        ...none(),
        threads: [],
      });
    const project = perProject.get(group)!;
    count(project);
    const thread = id === undefined ? undefined : threads.get(entry.thread);
    if (!thread && !log) continue;
    const line = thread?.id ?? "outside\n" + provider + "\n" + group;
    let row = perThread.get(line);
    if (!row) {
      row = thread
        ? { ...none(), id: line, title: thread.title, provider: thread.provider }
        : { ...none(), id: line, title: "Outside W Code", provider, outside: true };
      perThread.set(line, row);
      project.threads.push(row);
    }
    count(row);
  }
  const largest = (a: Row, b: Row) =>
    (options.metric === "cost" ? b.cost - a.cost : 0) || b.total - a.total;
  const projects = [...perProject.values()].sort(
    (a, b) => Number(a.id === undefined) - Number(b.id === undefined) || largest(a, b),
  );
  for (const project of projects) project.threads.sort(largest);
  for (const item of perProvider.values()) item.sessions = sessions[item.provider].size;
  return {
    resolution,
    buckets,
    totals,
    sessions: Object.values(sessions).reduce((sum, { size }) => sum + size, 0),
    providers: [...perProvider.values()].sort(largest),
    models: [...perModel.values()].sort(largest),
    projects,
    texts: [...perKind.values()].sort(largest),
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

export function costTypes({ costs }: Tokens): { label: string; value: number }[] {
  return [
    { label: "Input", value: costs.input },
    { label: "Cache read", value: costs.cacheRead },
    { label: "Cache write", value: costs.cacheWrite },
    { label: "Thinking", value: 0 },
    { label: "Output", value: costs.output },
  ];
}

/** Three digits at most, as T3 writes them: 8.50K, 12.3M, 999. */
export function formatTokens(value: number) {
  let unit = 0;
  let digits = 0;
  let scaled = Math.round(value);
  // Choose the unit after rounding, so 999,999 reads 1M rather than 1000K.
  while (Number(scaled.toFixed(digits)) >= 1000 && unit < 4) {
    scaled /= 1000;
    unit++;
    digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  }
  return scaled.toFixed(digits).replace(/\.0+$/, "") + ["", "K", "M", "B", "T"][unit];
}
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const formatUsd = (value: number) => dollars.format(value);
export const formatPercent = (share: number) =>
  share > 0 && share < 0.001
    ? "<0.1%"
    : share < 1 && share > 0.999
      ? ">99.9%"
      : (share * 100).toFixed(1) + "%";
export const plural = (count: number, noun: string) =>
  count.toLocaleString("en-US") + " " + noun + (count === 1 ? "" : "s");

/** Axis steps of 1, 2 or 5 times a power of ten, `least` at least, that cover the peak in about four. */
export function scale(peak: number, least = 1, count = 4) {
  if (peak <= 0) return { max: 0, ticks: [0] };
  const raw = peak / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / magnitude;
  const size = Math.max(least, (unit > 5 ? 10 : unit > 2 ? 5 : unit > 1 ? 2 : 1) * magnitude);
  const max = Math.ceil(peak / size) * size;
  return { max, ticks: Array.from({ length: Math.round(max / size) + 1 }, (_, i) => i * size) };
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const usedShare = ({ label, usedPercent }: UsageWindow) =>
  label + " " + Math.round(usedPercent) + "% used";
/**
 * What a model spends, for the composer's ring: the model's own window, else the account's longest
 * one. The label names the others after it. `names` are the model's ID and name.
 */
export function modelLimit(windows: UsageWindow[], names: string[]) {
  const ids = names.map(slug);
  const spent = windows
    .flatMap((window) => {
      const span = /^(Session|Weekly|Monthly|\d+-hour)(?: · (.+))?$/.exec(window.label);
      const kind = span ? span[1] : window.label;
      const scope = span ? span[2] : window.label;
      // Antigravity meters two families in one window, "Claude and GPT".
      const own = scope?.split(" and ").some((part) => ids.some((id) => id.includes(slug(part))));
      return scope && !own ? [] : [{ window, kind, own: !!own }];
    })
    .sort((a, b) => Number(b.own) - Number(a.own) || (b.window.minutes ?? 0) - (a.window.minutes ?? 0))
    // A week the model has for itself stands in for the account's.
    .filter(({ kind }, at, all) => all.findIndex((other) => other.kind === kind) === at)
    .map(({ window }) => window);
  if (!spent.length) return;
  const [main, ...others] = spent;
  return {
    percent: main.usedPercent,
    label: [
      usedShare(main),
      ...others.map((window) =>
        usedShare(window).replace(/^(Session|Weekly|Monthly)/, (word) => word.toLowerCase()),
      ),
    ].join(", "),
  };
}

/** The time from `now` until `then` in its two largest units, or nothing once it has come. */
export function wait(then: number, now: number) {
  const minutes = Math.max(0, Math.ceil((then - now) / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days) return days + "d " + hours + "h";
  if (hours) return hours + "h " + (minutes % 60) + "m";
  return minutes ? minutes + "m" : undefined;
}

/** How much of a window's time is left, from 1 to 0. Undefined when it has no clock. */
export const shareLeft = ({ resetsAt, minutes }: UsageWindow, now: number) =>
  resetsAt === undefined || !minutes
    ? undefined
    : Math.min(1, Math.max(0, (resetsAt - now) / (minutes * 60000)));
export type Pace = "ahead" | "on" | "under";
export function paceOf(usedPercent: number, share: number): Pace {
  const gap = usedPercent - (1 - share) * 100;
  return gap > 5 ? "ahead" : gap < -5 ? "under" : "on";
}
/** What is left of a window, and where the allowance would stand if it were spent evenly. */
export function allowance(
  window: UsageWindow,
  now: number,
): { left: number; refill?: string; timeLeft?: number; pace?: Pace } {
  const left = Math.round(100 - window.usedPercent);
  if (window.resetsAt === undefined) return { left };
  const refill = wait(window.resetsAt, now);
  const share = shareLeft(window, now);
  if (share === undefined) return { left, refill };
  return {
    left,
    refill,
    timeLeft: Math.round(share * 100),
    pace: paceOf(window.usedPercent, share),
  };
}
