import type { Methods, WorkspaceMethods } from "@w-code/contracts";
import { LONGEST_CALL } from "@w-code/contracts/calls";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeSocketCalls } from "./calls";
import { Disconnected, noAnswer, untilLost } from "./connection";

export class HostError extends Error {
  readonly _tag = "HostError";
  constructor(
    message: string,
    readonly status?: number,
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}
export function invalidResponse(cause: unknown) {
  return new HostError(cause instanceof Error ? cause.message : String(cause), undefined, cause);
}
export function lost(cause?: unknown) {
  if (!(cause instanceof DOMException && cause.name === "AbortError")) noAnswer();
  return new Disconnected();
}

type Request = (
  name: string,
  body: BodyInit,
  type: string,
  signal?: AbortSignal,
) => Effect.Effect<Response, HostError | Disconnected>;
export class HostTransport extends Context.Service<HostTransport, { request: Request }>()(
  "@w-code/web/HostTransport",
) {}

const openCalls = new Set([
  "run",
  "follow",
  "commandOutput",
  "taskEvents",
  "agentEvents",
  "cliRun",
  "snapShots",
  "devices",
  "deviceVideo",
]);
// Leave two of the browser's six HTTP slots free for other windows and Stop.
const mostRequests = 4;
const longestSave = 120_000;

type Page = {
  page: string;
  token: string | null;
  open: () => WebSocket;
  fetch: (url: string, options: RequestInit) => Promise<Response>;
  signedOut: () => void;
  reload: () => void;
};

export function transportLayer(page: Page) {
  return Layer.effect(
    HostTransport,
    Effect.gen(function* () {
      const socket = yield* Effect.acquireRelease(
        Effect.sync(() => makeSocketCalls(page.open)),
        (calls) => Effect.sync(calls.close),
      );
      let requests = 0;
      const send = Effect.fn("HostTransport.send")(function* (
        name: string,
        body: BodyInit,
        type: string,
        signal?: AbortSignal,
      ) {
        if (
          typeof body === "string" &&
          body.length <= LONGEST_CALL &&
          (openCalls.has(name) || requests >= mostRequests)
        ) {
          const answer = yield* socket.call(name, body, signal).pipe(Effect.mapError(lost));
          if (answer) return answer;
        }
        return yield* Effect.acquireUseRelease(
          Effect.sync(() => {
            requests++;
            return untilLost();
          }),
          (connection) =>
            Effect.tryPromise({
              try: (interrupted) =>
                page.fetch("/api/" + name, {
                  method: "POST",
                  headers: {
                    authorization: "Bearer " + page.token,
                    "Content-Type": type,
                    "x-w-code-page": page.page,
                  },
                  body,
                  signal: AbortSignal.any([interrupted, connection.signal, ...(signal ? [signal] : [])]),
                }),
              catch: lost,
            }),
          (connection) =>
            Effect.sync(() => {
              requests--;
              connection.stop();
            }),
        );
      });
      const request: Request = Effect.fn("HostTransport.request")(function* (name, body, type, signal) {
        const response = yield* send(name, body, type, signal);
        const { status } = response;
        if ([502, 503, 504].includes(status)) {
          yield* Effect.ignore(Effect.tryPromise(() => response.body?.cancel() ?? Promise.resolve()));
          return yield* Effect.fail(lost());
        }
        if (status === 401) page.signedOut();
        if (status === 409) page.reload();
        if (!response.ok) {
          const reason = yield* Effect.tryPromise({
            try: () => response.text(),
            catch: invalidResponse,
          });
          return yield* Effect.fail(new HostError(reason || "Disconnected from workspace", status));
        }
        return response;
      });
      return { request };
    }),
  );
}

export const post = (name: string, data: unknown, signal?: AbortSignal) =>
  Effect.flatMap(HostTransport, ({ request }) =>
    request(name, JSON.stringify(data), "application/json", signal),
  );

export const decode = <A>(response: Response) =>
  Effect.tryPromise({ try: () => response.json() as Promise<A>, catch: invalidResponse });

/** Fetch finishes at the headers. Keep the abort signal live until the body is decoded. */
function withRequestSignal<A, E, R>(use: (signal: AbortSignal) => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) => use(controller.signal),
    (controller, exit) =>
      Effect.sync(() => {
        if (exit._tag === "Failure") controller.abort();
      }),
  );
}

export function json<A>(name: string, args: unknown[]) {
  return withRequestSignal((signal) => post(name, args, signal).pipe(Effect.flatMap(decode<A>)));
}

export function callEffect<M extends Exclude<keyof Methods, keyof WorkspaceMethods>>(
  name: M,
  ...args: Parameters<Methods[M]>
) {
  const request = json<ReturnType<Methods[M]>>(name, args);
  return name === "persist"
    ? request.pipe(Effect.timeoutOrElse({ duration: longestSave, orElse: () => Effect.fail(lost()) }))
    : request;
}

export function callInEffect<M extends keyof WorkspaceMethods>(
  root: string,
  name: M,
  ...args: Parameters<WorkspaceMethods[M]>
) {
  return json<ReturnType<WorkspaceMethods[M]>>(name, [root, ...args]);
}

/** A zero-byte file still needs a first part to allocate its host path. */
export const uploadFile = Effect.fn("HostTransport.upload")(function* (
  file: File,
  copied: (bytes: number) => void,
) {
  const { request } = yield* HostTransport;
  const upload = crypto.randomUUID();
  let path = "";
  let offset = 0;
  do {
    const part = file.slice(offset, offset + 8 * 1024 * 1024);
    const query = new URLSearchParams({ upload, name: file.name, offset: String(offset) });
    path = yield* withRequestSignal((signal) =>
      request("attach?" + query, part, "application/octet-stream", signal).pipe(
        Effect.flatMap(decode<string>),
      ),
    );
    offset += part.size;
    copied(part.size);
  } while (offset < file.size);
  return path;
});
