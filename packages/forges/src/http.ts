import { Context, Data, Effect, Layer } from "effect";
import { runOperation } from "./operation";

export class ForgeFetch extends Context.Service<ForgeFetch, Fetch>()("w-code/forges/Fetch") {}
export const fetchLayer = (request: Fetch = fetch) => Layer.succeed(ForgeFetch, request);
export class TransportError extends Data.TaggedError("TransportError")<{ message: string }> {}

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
  readonly _tag = "ServiceError";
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
export function forgeApi(name: string, base: string, headers: Record<string, string>) {
  const root = new URL(base);
  const unreachable = () =>
    new TransportError({
      message: `Could not reach ${name} at ${root.host}. Check your connection and the address.`,
    });
  const send = Effect.fn("forge.send")(
    function* (path: string, { method = "GET", query = {}, body, type, accept }: Send = {}) {
      const request = yield* ForgeFetch;
      let url = yield* Effect.try({
        try: () => new URL(base + path),
        catch: () => new TransportError({ message: "Invalid address." }),
      });
      if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname))
        return yield* Effect.fail(new TransportError({ message: "Invalid address." }));
      for (const [key, value] of Object.entries(query))
        if (value !== undefined) url.searchParams.set(key, String(value));
      for (let hops = 0; ; hops++) {
        // Keep fetch and the body under one abort signal, even after headers arrive.
        const { response, text } = yield* Effect.tryPromise({
          try: async (signal) => {
            const response = await request(url.href, {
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
            return { response, text: await response.text() };
          },
          catch: (cause) => (cause instanceof ServiceError ? cause : unreachable()),
        });
        const location = response.headers.get("location");
        if (response.status >= 300 && response.status < 400) {
          const next = location && URL.canParse(location, url) ? new URL(location, url) : undefined;
          if (method !== "GET" || !next || next.origin !== root.origin || hops === 3)
            return yield* Effect.fail(
              new TransportError({
                message: `${name} at ${root.host} sent the request to another address, so it was stopped. Check the address in Settings.`,
              }),
            );
          url = next;
          continue;
        }
        if (!response.ok)
          return yield* Effect.fail(
            new ServiceError(failure(name, response.status, text), response.status),
          );
        return { text, headers: response.headers };
      }
    },
    Effect.timeoutOrElse({ duration: 30_000, orElse: () => Effect.fail(unreachable()) }),
  );

  function json<T>(path: string, options?: Send) {
    return send(path, options).pipe(
      Effect.flatMap(({ text, headers }) =>
        Effect.try({
          try: () => ({ data: JSON.parse(text) as T, headers }),
          catch: () =>
            new TransportError({
              message: `${name} returned an unreadable response. Check the address in Settings.`,
            }),
        }),
      ),
    );
  }
  return {
    send,
    json,
    write: (
      method: "POST" | "PUT" | "PATCH" | "DELETE",
      path: string,
      body: unknown,
      options?: Pick<Send, "query" | "type">,
    ) => Effect.asVoid(send(path, { ...options, method, body })),
    get: <T>(path: string, query?: Query) =>
      Effect.map(json<T>(path, { query }), (response) => response.data),
    post: <T>(path: string, body: unknown, query?: Query) =>
      Effect.map(json<T>(path, { method: "POST", body, query }), (response) => response.data),
  };
}

export function createApi(
  name: string,
  base: string,
  headers: Record<string, string>,
  request: Fetch = fetch,
) {
  const api = forgeApi(name, base, headers);
  // Bind once per signed-in client. A provider can run a whole paginated operation with this context.
  const execute = Effect.runPromiseWith(Context.make(ForgeFetch, request));
  const run = <A, E>(effect: Effect.Effect<A, E, ForgeFetch>, options?: { signal?: AbortSignal }) =>
    runOperation((signal) => execute(effect, { signal }), options?.signal);
  return {
    name,
    effects: api,
    run,
    json: <T>(path: string, options?: Send) => run(api.json<T>(path, options)),
    get: <T>(path: string, query?: Query) => run(api.get<T>(path, query)),
    post: <T>(path: string, body: unknown, query?: Query) => run(api.post<T>(path, body, query)),
    text: (path: string, query?: Query) =>
      run(Effect.map(api.send(path, { query, accept: "text/plain, */*" }), (response) => response.text)),
    /** A write whose answer does not matter. Some have none. */
    write: (...args: Parameters<typeof api.write>) => run(api.write(...args)),
  };
}

/** The page sorts dates as text, which only works when all are in UTC. */
export function utc(date: string | number) {
  const read = new Date(date);
  return Number.isNaN(read.getTime()) ? String(date) : read.toISOString();
}
