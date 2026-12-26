import { describe, expect, test } from "bun:test";
import {
  appliesTo,
  draftOf,
  expandValue,
  inputOf,
  isServerInput,
  newValue,
  serverProblem,
  valuesOf,
  type McpDraft,
  type McpServer,
} from ".";

const tracker: McpServer = {
  id: "one",
  name: "tracker",
  enabled: true,
  project: "C:/orbit",
  transport: {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [
      { name: "Authorization", secret: "key-1" },
      { name: "X-Team", value: "orbit" },
    ],
  },
};
const notes: McpDraft = { ...draftOf(), name: "notes", command: "npx", args: ["-y", "notes-mcp"] };
const problem = (draft: McpDraft, taken: string[] = []) => serverProblem(inputOf(draft), taken);

describe("the server form", () => {
  test("keeps a saved secret untouched, also under a new header name", () => {
    const draft = draftOf(tracker);
    expect(JSON.stringify(draft)).not.toContain('"value":"key-1"');
    const { enabled: _, ...sent } = tracker;
    expect(inputOf(draft)).toEqual(sent);
    const [secret, team] = draft.values;
    const renamed = inputOf({ ...draft, values: [{ ...secret, name: "X-Api-Key" }, team] });
    expect(valuesOf(renamed.transport)).toEqual([
      { name: "X-Api-Key", secret: "key-1" },
      { name: "X-Team", value: "orbit" },
    ]);
  });

  test("a typed value replaces the saved secret, and unticking Secret stores it as plain text", () => {
    const draft = draftOf(tracker);
    const values = (patch: Partial<McpDraft["values"][number]>) => {
      const { transport } = inputOf({ ...draft, values: [{ ...draft.values[0], ...patch }] });
      return transport.type === "http" && transport.headers;
    };
    expect(values({ value: "new" })).toEqual([{ name: "Authorization", set: "new" }]);
    expect(values({ value: "new", sensitive: false })).toEqual([
      { name: "Authorization", value: "new" },
    ]);
  });

  test("keeps arguments exactly unless they are edited", () => {
    const args = ["--label", "", "two\nlines"];
    const draft = draftOf({
      ...tracker,
      transport: { type: "stdio", command: "notes-mcp", args, env: [] },
    });
    expect(inputOf(draft).transport).toMatchObject({ args });
    const edited = { ...draft, args: ["--label", " ", "two\nlines", "new one"] };
    expect(inputOf(edited).transport).toMatchObject({ args: ["--label", "two\nlines", "new one"] });
  });

  test("names the field that stops a save", () => {
    expect(problem(notes)).toBeUndefined();
    for (const name of ["", "Notes", "1notes", "a__b", "notes_", "a b", "x".repeat(49), "workspace"])
      expect(problem({ ...notes, name })?.field).toBe("name");
    expect(problem(notes, ["notes"])).toMatchObject({ field: "name" });
    expect(problem({ ...notes, command: " " })).toMatchObject({ field: "command" });
    const http: McpDraft = { ...notes, type: "http", url: "http://127.0.0.1:8080/mcp" };
    expect(problem(http)).toBeUndefined();
    for (const url of ["", "tracker.example/mcp", "file:///etc/passwd", "https://me:pw@tracker.example"])
      expect(problem({ ...http, url })?.field).toBe("url");
  });

  test("checks each variable or header", () => {
    const row = (name: string, value = "x", sensitive = true) => ({
      ...newValue(),
      name,
      value,
      sensitive,
    });
    const env = (...values: McpDraft["values"]) => problem({ ...notes, values });
    expect(env(row("API_KEY"), row("DEBUG", "", false))).toBeUndefined();
    expect(env(row("API_KEY"), row("api_key"))).toMatchObject({ field: "value", index: 1 });
    expect(env(row("API-KEY"))).toMatchObject({ index: 0 });
    expect(env(row("API_KEY", ""))).toMatchObject({ index: 0, message: "Enter a value, or remove it." });
    expect(env(row("API_KEY", "a\r\nHost: b"))).toMatchObject({ index: 0 });
    // 834 three-byte characters are over what Windows can store.
    expect(env(row("API_KEY", "€".repeat(833)))).toBeUndefined();
    expect(env(row("API_KEY", "€".repeat(834)))).toMatchObject({ index: 0 });
    const http: McpDraft = { ...notes, type: "http", url: "https://tracker.example" };
    expect(problem({ ...http, values: [row("X-Api-Key")] })).toBeUndefined();
    expect(problem({ ...http, values: [row("X Key:")] })).toMatchObject({ index: 0 });
  });
});

test("a request must be one kind of server with one kind of value", () => {
  expect(isServerInput(inputOf(notes))).toBeTrue();
  expect(isServerInput(inputOf(draftOf(tracker)))).toBeTrue();
  const env = (value: unknown) =>
    isServerInput({ name: "a", transport: { type: "stdio", command: "a", args: [], env: [value] } });
  expect(env({ name: "A", value: "b" })).toBeTrue();
  expect(env({ name: "A", value: "b", secret: "c" })).toBeFalse();
  expect(env({ name: "A" })).toBeFalse();
  for (const input of [
    null,
    [],
    { name: "a" },
    { name: "a", transport: { type: "sse", url: "https://a", headers: [] } },
    { name: "a", transport: { type: "stdio", url: "https://a", headers: [] } },
    { name: "a", project: 1, transport: inputOf(notes).transport },
  ])
    expect(isServerInput(input)).toBeFalse();
});

test("a server applies to its own project or to all of them, while it is on", () => {
  const { project: _, ...global } = tracker;
  expect(appliesTo(tracker, "C:/orbit")).toBeTrue();
  expect(appliesTo(tracker, "C:/other")).toBeFalse();
  expect(appliesTo(tracker, undefined)).toBeFalse();
  expect(appliesTo(global, "C:/other")).toBeTrue();
  expect(appliesTo({ ...global, enabled: false }, "C:/other")).toBeFalse();
});

test("values can name environment variables, and a missing one is reported by name", () => {
  const env = { TOKEN: "t0ken", EMPTY: "" };
  expect(expandValue("plain", env)).toEqual({ value: "plain", expanded: false });
  expect(expandValue("Bearer ${TOKEN}", env)).toEqual({ value: "Bearer t0ken", expanded: true });
  expect(expandValue("${EMPTY:-none}", env)).toEqual({ value: "none", expanded: true });
  expect(expandValue("${NOPE}", env)).toEqual({ missing: "NOPE" });
});
