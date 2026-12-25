export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Query = Record<string, string | number | boolean | undefined>;
type Send = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Query;
  body?: unknown;
  /** The content type of `body`, where that is not plain JSON. */
  type?: string;
  accept?: string;
};

export class ServiceError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Fills a path. Every value becomes one segment, so none can climb out of the API's folder. */
export function path(strings: TemplateStringsArray, ...values: (string | number)[]) {
  return String.raw(
    { raw: strings },
    ...values.map((value) => {
      if (/^\.{0,2}$/.test(String(value))) throw Error("Invalid name.");
      return encodeURIComponent(value);
    }),
  );
}

/** The sentence a service puts in its error, which says best what to correct. */
function reason(text: string) {
  let found: unknown;
  try {
    const body = JSON.parse(text);
    const first = body.errors?.[0];
    found =
      body.error?.message ??
      body.message ??
      body.detail ??
      body.errorMessages?.[0] ??
      first?.message ??
      first ??
      Object.values(body.errors ?? {})[0] ??
      body.error;
  } catch {
    return "";
  }
  if (Array.isArray(found)) found = found[0];
  // GitLab names the field a reason is about: { base: ["…"] }.
  else if (found && typeof found === "object") found = Object.values(found).flat()[0];
  return typeof found === "string" ? found.replace(/\s+/g, " ").trim().slice(0, 300) : "";
}

function failure(name: string, status: number, text: string) {
  if (status === 401) return `${name} did not accept your token. Sign in again in Settings.`;
  if (status === 403) {
    const said = reason(text);
    return (
      `${name} denied access. Check what your token may do and your permissions there.` +
      (said && !/^403|^forbidden$/i.test(said) ? ` It said: ${said}` : "")
    );
  }
  if (status === 404) return `${name} could not find this. Check the address and your access.`;
  if (status === 429) return `${name} rate limit reached. Try again later.`;
  if (status >= 400 && status < 500) {
    const said = reason(text);
    return said
      ? `${name} rejected the request: ${said}`
      : `${name} rejected the request. Check what you entered and try again.`;
  }
  return `${name} request failed. Try again later.`;
}

export type Api = ReturnType<typeof createApi>;

/**
 * Talks to one address with one token. The address comes from the sign-in, never from a Git remote,
 * a page or an answer. A redirect is followed only on the same server, because it repeats the token.
 */
export function createApi(
  name: string,
  base: string,
  headers: Record<string, string>,
  request: Fetch = fetch,
) {
  const root = new URL(base);
  async function send(path: string, { method = "GET", query = {}, body, type, accept }: Send = {}) {
    let url = new URL(base + path);
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname))
      throw Error("Invalid address.");
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) url.searchParams.set(key, String(value));
    const signal = AbortSignal.timeout(30_000);
    for (let hops = 0; ; hops++) {
      let response, text;
      try {
        response = await request(url.href, {
          method,
          redirect: "manual",
          signal,
          headers: {
            ...headers,
            accept: accept ?? "application/json",
            "user-agent": "W-Code",
            ...(body === undefined ? {} : { "content-type": type ?? "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        text = await response.text();
      } catch (error) {
        if (error instanceof ServiceError) throw error;
        throw Error(`Could not reach ${name} at ${root.host}. Check your connection and the address.`);
      }
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400) {
        const next = location && URL.canParse(location, url) ? new URL(location, url) : undefined;
        if (method !== "GET" || !next || next.origin !== root.origin || hops === 3)
          throw Error(
            `${name} at ${root.host} sent the request to another address, so it was stopped. Check the address in Settings.`,
          );
        url = next;
        continue;
      }
      if (!response.ok) throw new ServiceError(failure(name, response.status, text), response.status);
      return { text, headers: response.headers };
    }
  }
  async function json<T>(path: string, options?: Send): Promise<{ data: T; headers: Headers }> {
    const { text, headers } = await send(path, options);
    try {
      return { data: JSON.parse(text), headers };
    } catch {
      throw Error(`${name} returned an unreadable response. Check the address in Settings.`);
    }
  }
  return {
    name,
    json,
    get: async <T>(path: string, query?: Query) => (await json<T>(path, { query })).data,
    post: async <T>(path: string, body: unknown, query?: Query) =>
      (await json<T>(path, { method: "POST", body, query })).data,
    text: async (path: string, query?: Query) =>
      (await send(path, { query, accept: "text/plain, */*" })).text,
    /** A write whose answer does not matter. Some have none. */
    write: async (
      method: "POST" | "PUT" | "PATCH" | "DELETE",
      path: string,
      body: unknown,
      options?: Pick<Send, "query" | "type">,
    ) => void (await send(path, { ...options, method, body })),
  };
}

/** The page sorts dates as text, which only works when all are in UTC. */
export function utc(date: string | number) {
  const read = new Date(date);
  return Number.isNaN(read.getTime()) ? String(date) : read.toISOString();
}
