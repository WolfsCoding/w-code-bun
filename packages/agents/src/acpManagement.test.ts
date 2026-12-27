import { expect, test } from "bun:test";
import { Effect } from "effect";
import { manage, type AcpManagement } from "./acpManagement";
import { join } from "node:path";

const cwd = process.cwd();
const caps: AcpManagement = { list: true, resume: true, delete: true, providers: true, logout: true };

test("a session page stays in the requested project and keeps its continuation cursor", async () => {
  const result = await Effect.runPromise(
    manage(caps, cwd, { kind: "list", cursor: "before" }, (method, input) => {
      expect(method).toBe("session/list");
      expect(input).toEqual({ cwd, cursor: "before" });
      return Effect.succeed({
        sessions: [
          { sessionId: "work", cwd, title: "In this project" },
          { sessionId: "other", cwd: join(cwd, "other") },
          { sessionId: "invalid\n", cwd },
        ],
        nextCursor: "after",
      });
    }),
  );
  expect(result.sessions).toEqual([{ sessionId: "work", title: "In this project" }]);
  expect(result.nextCursor).toBe("after");
});

test("ACP headers are write-only and provider lists cannot expose stored credentials", async () => {
  const config = {
    providerId: "api",
    apiType: "openai",
    baseUrl: "https://example.com/v1",
    headers: { Authorization: "Bearer private" },
  };
  const result = await Effect.runPromise(
    manage(caps, cwd, { kind: "providers" }, () =>
      Effect.succeed({
        providers: [{ providerId: "api", supported: ["openai"], current: config }],
      }),
    ),
  );
  expect(result.configurations?.[0].current).toEqual({
    apiType: config.apiType,
    baseUrl: config.baseUrl,
  });
  const saved = await Effect.runPromise(
    manage(caps, cwd, { kind: "set", ...config }, (method, input) => {
      expect(method).toBe("providers/set");
      expect(input).toEqual(config);
      return Effect.succeed(config);
    }),
  );
  expect(saved).toEqual(caps);
  let sent = false;
  await expect(
    Effect.runPromise(
      manage(caps, cwd, { kind: "set", ...config, headers: { bad: "two\nlines" } }, () => {
        sent = true;
        return Effect.succeed({});
      }),
    ),
  ).rejects.toThrow();
  expect(sent).toBe(false);
});

test("management does not send methods missing from the capability list", async () => {
  const requests: string[] = [];
  for (const action of [
    { kind: "logout" },
    { kind: "delete", sessionId: "work" },
    { kind: "disable", providerId: "api" },
  ] as const) {
    const send = (method: string) => {
      requests.push(method);
      return Effect.succeed({});
    };
    await expect(
      Effect.runPromise(
        manage({ ...caps, logout: false, delete: false, providers: false }, cwd, action, send),
      ),
    ).rejects.toThrow();
    await Effect.runPromise(manage(caps, cwd, action, send));
  }
  expect(requests).toEqual(["logout", "session/delete", "providers/disable"]);
});
