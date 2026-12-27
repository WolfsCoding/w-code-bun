import { Cause, Effect, Exit, Fiber, FiberSet, Schema } from "effect";
import { PersistenceError } from "../threads/persistence";
import { WorkspaceError } from "@w-code/workspace";
import { isAbsolute } from "node:path";
import { accessModes } from "@w-code/agents/access";
import { isAgentOptions } from "@w-code/agents/agentOptions";
import { providerIds } from "@w-code/agents/providers";
import type { Job, Methods, WorkspaceMethods } from "@w-code/contracts";
import { UnknownPage } from "@w-code/contracts/sync";
import { localOnly, permits } from "@w-code/remote/policy";
import type { Device } from "@w-code/remote/types";
import type { RemoteAccess } from "@w-code/remote";
import type { Devices } from "@w-code/devices/host";
import type { BrowserSessions } from "@w-code/browser";
import type { StateSync } from "../threads/sync";
import type { history } from "../threads/history";
import type { attachmentFiles } from "../threads/attachments";
import { endedOutput, type commandOutputs } from "../threads/commandOutput";

// Check the original object so optional fields and client extensions survive unchanged.
// The checkout and attachment services own path authorization and its specific errors.
export const isJob = Schema.is(
  Schema.Struct({
    id: Schema.NonEmptyString,
    prompt: Schema.String.check(Schema.isPattern(/\S/)),
    provider: Schema.Literals(providerIds),
    access: Schema.Literals([...accessModes, "read-only"]),
    account: Schema.optional(Schema.String),
    agentOptions: Schema.optional(Schema.NullOr(Schema.declare(isAgentOptions))),
    folders: Schema.optional(
      Schema.NullOr(Schema.Array(Schema.String.check(Schema.makeFilter(isAbsolute)))),
    ),
    turnId: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const isId = Schema.is(Schema.String);
const positional = Schema.is(Schema.Array(Schema.Unknown));
const turn = { id: Schema.String, turnId: Schema.String, workspace: Schema.Unknown };
const follows = Schema.is(Schema.Struct(turn));
const output = Schema.is(Schema.Struct({ ...turn, step: Schema.String }));

/** Who made a call: the page, when it told, and the device when it came through the gateway. */
type Caller = { page?: string; device?: Device };

type Reply<A> = A | Promise<A> | Effect.Effect<A, unknown>;
export type WorkspaceCalls<Checkout> = {
  [M in keyof WorkspaceMethods]: (
    at: Checkout,
    ...args: Parameters<WorkspaceMethods[M]>
  ) => Reply<ReturnType<WorkspaceMethods[M]>>;
} & ThisType<Caller>;

export type HostCalls = {
  [M in Exclude<keyof Methods, keyof WorkspaceMethods>]: (
    ...args: Parameters<Methods[M]>
  ) => Reply<ReturnType<Methods[M]>>;
} & ThisType<Caller>;

export function streamResponse(stream: ReadableStream<Uint8Array>) {
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
  });
}

type Services<Checkout> = {
  requests: FiberSet.FiberSet<unknown, unknown>;
  pending: FiberSet.FiberSet<unknown, unknown>;
  methods: HostCalls;
  scoped: WorkspaceCalls<Checkout>;
  requireOpen(): void;
  run(job: Job): Effect.Effect<Response, RequestFailure>;
  checkout(root: unknown): Promise<Checkout>;
  sync?: StateSync["Service"];
  devices: Devices;
  browser?: BrowserSessions["Service"];
  attachments: ReturnType<typeof attachmentFiles>;
  remote(): RemoteAccess["Service"] | undefined;
  outputs: ReturnType<typeof commandOutputs>;
  running(id: string): boolean;
  log(method: string, error: unknown): void;
};

class RequestFailure extends Schema.TaggedError<RequestFailure>()("RequestFailure", {
  cause: Schema.Defect(),
}) {
  override get message() {
    return this.cause instanceof Error ? this.cause.message : "Bad request";
  }
}

const failed = (cause: unknown) =>
  cause instanceof RequestFailure
    ? cause
    : new RequestFailure({
        cause:
          cause instanceof PersistenceError || cause instanceof WorkspaceError ? cause.cause : cause,
      });
export const request = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: failed });
const binary = (body: BodyInit | Uint8Array, type = "application/octet-stream") =>
  new Response(body as BodyInit, { headers: { "Content-Type": type, "Cache-Control": "no-store" } });

// Only the wire boundary is dynamically keyed. Preserve the receiver for page and
// device methods and evaluate native handlers on the current request fiber.
const isOperation = <A>(reply: Reply<A>): reply is Effect.Effect<A, unknown> => Effect.isEffect(reply);
type WireHandler = (this: Caller, ...args: unknown[]) => Reply<ReturnType<Methods[keyof Methods]>>;
const invoke = Effect.fn("Host.invoke")(function* (
  requests: FiberSet.FiberSet<unknown, unknown>,
  handler: WireHandler,
  caller: Caller,
  args: readonly unknown[],
) {
  const operation = yield* Effect.try({
    try: () => handler.call(caller, ...args),
    catch: failed,
  });
  if (isOperation(operation))
    return yield* FiberSet.run(requests, operation).pipe(
      Effect.flatMap(Fiber.join),
      Effect.mapError(failed),
    );
  if (operation instanceof Promise) return yield* request(() => operation);
  return operation;
});

/** HTTP, remote and multiplexed socket requests share the same authorization and lookup. */
export function makeDispatch<Checkout extends { journal: ReturnType<typeof history> }>(
  services: Services<Checkout>,
) {
  const { methods, scoped, sync, devices, browser } = services;
  const admitted = Effect.fn("Host.admitted")(function* (call: Effect.Effect<Response, RequestFailure>) {
    const fiber = yield* FiberSet.run(services.pending, call);
    const result = yield* Fiber.await(fiber);
    if (Exit.isFailure(result) && Cause.hasInterruptsOnly(result.cause))
      return yield* failed(Error("Workspace closed"));
    return yield* result;
  });
  const perform = Effect.fn("Host.dispatch")(function* (method: string, args: unknown, caller: Caller) {
    if (caller.device && localOnly.has(method))
      return yield* failed(Error("Only W Code on that computer can do this."));
    if (!permits(caller.device?.scopes, method, args))
      return yield* failed(Error("This client does not have permission to do that."));
    yield* Effect.try({ try: services.requireOpen, catch: failed });

    if (method === "run") {
      if (!isJob(args)) return yield* failed(Error("Invalid job"));
      // Older clients send null for omitted options. Normalize before following or saving the turn.
      const job = { ...args };
      for (const key of ["folders", "agentOptions", "turnId"] as const)
        if (job[key] === null) delete job[key];
      if (sync && job.turnId != null) yield* sync.follows(caller.page, job.turnId);
      return yield* services.run(job as Job);
    }
    if (method === "follow") {
      if (!follows(args)) return yield* failed(Error("Unknown workspace"));
      if (sync) yield* sync.follows(caller.page, args.turnId);
      const { journal } = yield* request(() => services.checkout(args.workspace));
      return streamResponse(journal.follow(args.id, args.turnId));
    }
    if (method === "commandOutput") {
      if (!output(args)) return yield* failed(Error("Unknown workspace"));
      const { workspace, id, turnId, step } = args;
      const { journal } = yield* request(() => services.checkout(workspace));
      const kept = journal.keptOutput(id, turnId, step);
      return streamResponse(
        kept || !services.running(id) ? endedOutput(kept) : services.outputs.follow(id, step),
      );
    }
    if (!positional(args)) return yield* failed(Error("Unknown method"));
    const [id] = args;
    if (method === "deviceFrame" && isId(id))
      return binary(yield* request(() => devices.frame(id)), "image/png");
    if (
      method === "browserDownload" &&
      isId(id) &&
      browser &&
      (!caller.device || services.remote()?.devServers)
    )
      return browser.download(id);
    if (method === "deviceVideo" && isId(id)) return binary(yield* request(() => devices.video(id)));
    if (method === "guestFile" && !caller.device) {
      const remote = services.remote();
      if (remote) return binary(remote.guestFile(id));
    }
    if (Object.hasOwn(scoped, method)) {
      const [root, ...rest] = args;
      const at = yield* request(() => services.checkout(root));
      const handler = scoped[method as keyof typeof scoped] as WireHandler;
      return Response.json(yield* invoke(services.requests, handler, caller, [at, ...rest]));
    }
    if (!Object.hasOwn(methods, method)) return yield* failed(Error("Unknown method"));
    const handler = methods[method as keyof typeof methods] as WireHandler;
    return Response.json(yield* invoke(services.requests, handler, caller, args));
  });

  const answer = Effect.fn("Host.answer")(function* (method: string, req: Request, device?: Device) {
    if (method === "attach") {
      if (!permits(device?.scopes, method))
        return yield* failed(Error("This client does not have permission to upload attachments."));
      const part = yield* request(() => req.arrayBuffer());
      yield* Effect.try({ try: services.requireOpen, catch: failed });
      return yield* admitted(
        request(() => services.attachments.write(new URL(req.url).searchParams, part)).pipe(
          Effect.map((result) => Response.json(result)),
        ),
      );
    }
    const args = yield* request(() => req.json());
    const id = req.headers.get("x-w-code-page");
    return yield* admitted(
      perform(method, args, { device, page: id && id.length <= 64 ? id : undefined }),
    );
  });

  // Preserve exceptions from synchronous domain methods and JSON serialization too.
  const local = (method: string, call: Effect.Effect<Response, RequestFailure>) =>
    Effect.runPromise(
      call.pipe(
        Effect.mapError((error) => error.cause),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            const error = Cause.squash(cause);
            const unknownPage = error instanceof UnknownPage;
            if (
              !unknownPage &&
              (method === "run" ||
                method === "follow" ||
                Object.hasOwn(scoped, method) ||
                Object.hasOwn(methods, method))
            )
              services.log(method, error);
            return new Response(error instanceof Error ? error.message : "Bad request", {
              status: unknownPage ? 409 : 400,
            });
          }),
        ),
      ),
    );

  return {
    socket: (method: string, args: unknown, caller: Caller) =>
      local(method, admitted(perform(method, args, caller))),
    http(path: string, req: Request) {
      const method = path.slice(5);
      return local(
        method,
        path.startsWith("/api/") ? answer(method, req) : Effect.fail(failed(Error("Unknown request"))),
      );
    },
    // The gateway owns its refusal status codes and needs the original exception.
    remote: (method: string, req: Request, device: Device) =>
      Effect.runPromise(answer(method, req, device).pipe(Effect.mapError((error) => error.cause))),
  };
}
