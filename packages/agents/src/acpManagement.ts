import { resolve } from "node:path";
import { Effect } from "effect";
import type { Json } from "./appServer";

/** Management operations an ACP agent can advertise at initialization. */
export type AcpAction =
  | { kind: "probe" | "logout" | "providers" }
  | { kind: "list"; cursor?: string }
  | { kind: "delete"; sessionId: string }
  | { kind: "disable"; providerId: string }
  | {
      kind: "set";
      providerId: string;
      apiType: string;
      baseUrl: string;
      headers?: Record<string, string>;
    };

export type NativeSession = { sessionId: string; title?: string };
export type NativeProvider = {
  providerId: string;
  supported: string[];
  required: boolean;
  current?: { apiType: string; baseUrl: string };
};
export type AcpManagement = {
  list: boolean;
  resume: boolean;
  delete: boolean;
  providers: boolean;
  logout: boolean;
  sessions?: NativeSession[];
  nextCursor?: string;
  configurations?: NativeProvider[];
};

function text(value: unknown, size = 512): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= size &&
    !/[\x00-\x1f\x7f]/.test(value)
  );
}
function endpoint(value: unknown): value is string {
  if (!text(value, 2048)) return false;
  const url = URL.parse(value);
  return (
    !!url &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    ["https:", "http:"].includes(url.protocol)
  );
}
function headersValid(value: unknown) {
  return (
    value === undefined ||
    (!!value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length <= 64 &&
      Object.entries(value).every(([key, v]) => /^[\w-]{1,128}$/.test(key) && text(v, 8192)))
  );
}

/** Expose only known methods and fields. In particular no request headers come back to the UI. */
export const manage = Effect.fn("Acp.manage")(function* (
  capabilities: AcpManagement,
  cwd: string,
  action: AcpAction,
  call: (method: string, args: Json) => Effect.Effect<Json, Error>,
) {
  const result = { ...capabilities };
  switch (action.kind) {
    case "probe":
      return result;
    case "logout":
      if (!result.logout) break;
      yield* call("logout", {});
      return result;
    case "delete":
      if (!result.delete || !text(action.sessionId)) break;
      yield* call("session/delete", { sessionId: action.sessionId });
      return result;
    case "list": {
      if (!result.list || (action.cursor !== undefined && !text(action.cursor, 4096))) break;
      const page = yield* call("session/list", { cwd, cursor: action.cursor });
      if (!Array.isArray(page.sessions)) break;
      result.sessions = page.sessions.slice(0, 500).flatMap((item) => {
        if (!text(item?.sessionId) || !text(item.cwd, 4096) || resolve(item.cwd) !== resolve(cwd))
          return [];
        return [{ sessionId: item.sessionId, title: text(item.title) ? item.title : undefined }];
      });
      if (text(page.nextCursor, 4096)) result.nextCursor = page.nextCursor;
      return result;
    }
    case "providers": {
      if (!result.providers) break;
      const page = yield* call("providers/list", {});
      if (!Array.isArray(page.providers)) break;
      result.configurations = page.providers.slice(0, 64).flatMap((item) => {
        if (!text(item?.providerId, 256) || !Array.isArray(item.supported)) return [];
        const supported = item.supported.filter((s: unknown) => text(s, 64)).slice(0, 16);
        const current = item.current;
        return [
          {
            providerId: item.providerId,
            required: item.required === true,
            supported,
            current:
              text(current?.apiType, 64) && endpoint(current?.baseUrl)
                ? { apiType: current.apiType, baseUrl: current.baseUrl }
                : undefined,
          },
        ];
      });
      return result;
    }
    case "set": {
      const { providerId, apiType, baseUrl, headers } = action;
      if (
        !result.providers ||
        !text(providerId, 256) ||
        !text(apiType, 64) ||
        !endpoint(baseUrl) ||
        !headersValid(headers)
      )
        break;
      yield* call("providers/set", { providerId, apiType, baseUrl, headers }).pipe(
        Effect.mapError(() => Error("The agent could not save that provider.")),
      );
      return result;
    }
    case "disable":
      if (!result.providers || !text(action.providerId, 256)) break;
      yield* call("providers/disable", { providerId: action.providerId });
      return result;
  }
  return yield* Effect.fail(Error("Invalid request or unsupported ACP operation."));
});
