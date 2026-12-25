import {
  claudeWindows,
  codexWindows,
  isLimitProvider,
  personOf,
  type LimitProvider,
  type UsageWindow,
} from "./limits";

/** An address that reports quotas: a small JSON endpoint, or a CLIProxyAPI hub that pools accounts. */
export type LimitSourceKind = "http" | "hub";
export type SourceAccount = {
  id: string;
  label: string;
  provider?: LimitProvider;
  person?: string;
} & ({ windows: UsageWindow[] } | { error: string });
/** `skipped` names the hub's providers whose accounts cannot be read here. */
export type SourceReading = { accounts: SourceAccount[]; skipped?: string[] };

const LARGEST = 1024 * 1024;
/** What went wrong, in words that hold nothing of the answer, the address or the key. */
export class SourceError extends Error {}

/** The address without a hub's web panel at its end, or undefined when it cannot be asked. */
export function sourceUrl(text: string, kind: LimitSourceKind) {
  const url = URL.parse(text.trim());
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return;
  if (kind === "hub") {
    url.pathname = url.pathname.replace(/(\/management\.html)?\/*$/i, "/");
    url.search = "";
  }
  url.hash = "";
  return url;
}

async function json(who: string, seconds: number, url: URL, init: RequestInit, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(seconds * 1000);
  try {
    const response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      void response.body?.cancel();
      throw new SourceError(`${who} answered with HTTP ${response.status}.`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > LARGEST) throw new SourceError(who + " sent more than 1 MB.");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
  } catch (error) {
    if (error instanceof SourceError) throw error;
    if (timeout.aborted) throw new SourceError(`${who} did not answer within ${seconds} seconds.`);
    if (error instanceof SyntaxError) throw new SourceError(who + " did not answer with JSON.");
    const code = (error as { code?: unknown }).code;
    throw new SourceError(
      who +
        " could not be reached" +
        (typeof code === "string" && /^\w{1,64}$/.test(code) ? ` (${code}).` : "."),
    );
  }
}

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {};
const list = (value: unknown) => (Array.isArray(value) ? value.map(fields) : undefined);
const text = (value: unknown, limit = 80) =>
  typeof value === "string" ? value.trim().slice(0, limit) : "";
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

async function readHttp(url: URL, token: string, signal?: AbortSignal): Promise<SourceReading> {
  const headers = {
    accept: "application/json",
    ...(token && { authorization: "Bearer " + token }),
  };
  const answer = fields(await json("The source", 10, url, { headers }, signal));
  const accounts = answer.version === 1 ? list(answer.accounts) : undefined;
  const unknown = () => new SourceError("The source did not answer with a quota list of version 1.");
  if (!accounts) throw unknown();
  return {
    accounts: accounts.slice(0, 100).map((account) => {
      const id = text(account.id);
      const label = text(account.label);
      const windows = list(account.windows)?.map((window): UsageWindow => {
        const label = text(window.label);
        const used = number(window.usedPercent);
        if (!label || used === undefined) throw unknown();
        const resetsAt = Date.parse(text(window.resetsAt));
        return {
          label,
          usedPercent: Math.min(100, Math.max(0, used)),
          ...(Number.isFinite(resetsAt) && { resetsAt }),
        };
      });
      if (!id || !label || !windows) throw unknown();
      return { id, label, windows: windows.slice(0, 20) };
    }),
  };
}

// The hub puts the account's token in place of $TOKEN$ and never tells it.
const token = "Bearer $TOKEN$";
const codexWindow = (value: unknown) => {
  const window = fields(value);
  const seconds = number(window.limit_window_seconds);
  return {
    usedPercent: window.used_percent,
    windowDurationMins: seconds && seconds / 60,
    resetsAt: window.reset_at,
  };
};
const hubProviders: Partial<
  Record<
    LimitProvider,
    {
      url: string;
      header: (file: Fields) => Record<string, string>;
      windows: (body: Fields) => UsageWindow[];
    }
  >
> = {
  codex: {
    url: "https://chatgpt.com/backend-api/wham/usage",
    header(file) {
      const account = text(fields(file.id_token).chatgpt_account_id);
      return {
        Authorization: token,
        "OpenAI-Beta": "codex-1",
        Originator: "Codex Desktop",
        ...(account && { "Chatgpt-Account-Id": account }),
      };
    },
    windows(body) {
      const limit = fields(body.rate_limit);
      return codexWindows({
        rateLimits: {
          planType: text(body.plan_type) || null,
          primary: codexWindow(limit.primary_window),
          secondary: codexWindow(limit.secondary_window),
        },
      });
    },
  },
  claude: {
    url: "https://api.anthropic.com/api/oauth/usage",
    // The endpoint can refuse a client that is not Claude Code.
    header: () => ({
      Authorization: token,
      "anthropic-beta": "oauth-2025-04-20",
      "User-Agent": "claude-code/2.1.273",
    }),
    windows: (body) => claudeWindows({ rate_limits_available: true, rate_limits: body }) ?? [],
  },
};

async function readHub(base: URL, key: string, signal?: AbortSignal): Promise<SourceReading> {
  const ask = async (path: string, body?: object) =>
    fields(
      await json(
        "The hub",
        15,
        new URL("v0/management/" + path, base),
        {
          headers: {
            authorization: "Bearer " + key,
            ...(body && { "content-type": "application/json" }),
          },
          ...(body && { method: "POST", body: JSON.stringify(body) }),
        },
        signal,
      ),
    );
  const files = list((await ask("auth-files")).files)?.filter((file) => file.disabled !== true);
  if (!files) throw new SourceError("The hub did not list its accounts.");
  const accounts: SourceAccount[] = [];
  const skipped = new Set<string>();
  const waiting: (() => Promise<void>)[] = [];
  for (const file of files) {
    const provider = text(file.provider);
    const id = text(file.id, 300);
    const reader = isLimitProvider(provider) ? hubProviders[provider] : undefined;
    if (!isLimitProvider(provider) || !reader) {
      if (provider) skipped.add(provider);
      continue;
    }
    const at = accounts.length;
    const person = personOf(provider, file.email);
    const account = {
      id,
      label: text(file.email) || text(id) || "Account",
      provider,
      ...(person && { person }),
    };
    accounts.push({ ...account, windows: [] });
    waiting.push(async () => {
      const { url, header, windows } = reader;
      try {
        const answer = await ask("api-call", {
          auth_index: file.auth_index,
          method: "GET",
          url,
          header: header(file),
        });
        const status = number(answer.status_code) ?? 0;
        if (status < 200 || status > 299)
          throw new SourceError(`The provider refused the hub (HTTP ${status}).`);
        const found = windows(fields(JSON.parse(String(answer.body))));
        accounts[at] = found.length
          ? { ...account, windows: found }
          : { ...account, error: "This account has no usage windows to report." };
      } catch (error) {
        accounts[at] = {
          ...account,
          error: error instanceof SourceError ? error.message : "The hub's answer could not be read.",
        };
      }
    });
  }
  // A hub can pool many accounts, and each is a request of its own.
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) await next();
    }),
  );
  return { accounts, ...(skipped.size && { skipped: [...skipped].sort() }) };
}

export function readLimitSource(
  source: { kind: LimitSourceKind; url: string },
  token: string,
  signal?: AbortSignal,
): Promise<SourceReading> {
  const url = sourceUrl(source.url, source.kind);
  if (!url) return Promise.reject(new SourceError("The address is not valid."));
  return (source.kind === "http" ? readHttp : readHub)(url, token, signal);
}
