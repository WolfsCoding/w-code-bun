import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftOf, inputOf, serverProblem } from "../mcp";
import { agentConfigs, findServers, type AgentConfigs } from "./mcpImport";

let home: string;
let files: AgentConfigs;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "wcb-import-"));
  files = agentConfigs({}, home);
});
afterEach(() => rm(home, { recursive: true, force: true }));
const project = join(import.meta.dir, "orbit");

test("reads both agents' servers without the values written into them", async () => {
  await Bun.write(
    files.claude,
    JSON.stringify({
      oauthAccount: { email: "someone@example.com" },
      mcpServers: {
        "My Tracker": {
          type: "http",
          url: "https://user:url-secret@tracker.example/mcp",
          headers: { Authorization: "Bearer written-secret", "X-Team": "${TEAM}" },
          oauth: { clientId: "one" },
        },
        old: { type: "sse", url: "https://old.example/sse" },
        broken: "nothing",
      },
      projects: {
        [project.replaceAll("\\", "/")]: {
          mcpServers: {
            notes: {
              command: "notes-mcp",
              args: ["--root", "${HOME}"],
              env: { KEY: "${KEY:-fallback-secret}", MODE: "" },
            },
          },
        },
        "/elsewhere": { mcpServers: { hidden: { command: "hidden-mcp" } } },
      },
    }),
  );
  await Bun.write(
    files.codex,
    `[mcp_servers.search]
url = "https://search.example/mcp"
bearer_token_env_var = "SEARCH_TOKEN"
startup_timeout_sec = 20
http_headers = { "X-Key" = "written-secret" }
env_http_headers = { "X-Region" = "REGION" }

[mcp_servers.files]
command = "files-mcp"
env = { TOKEN = "written-secret" }
env_vars = ["PATH_EXTRA", { name = "TOKEN", source = "local" }]
`,
  );
  const before = await Promise.all([Bun.file(files.claude).text(), Bun.file(files.codex).text()]);
  const servers = await findServers(files, [project]);
  expect(servers).toEqual([
    {
      agents: ["claude"],
      server: {
        name: "my-tracker",
        transport: {
          type: "http",
          url: "https://tracker.example/mcp",
          headers: [
            { name: "Authorization", set: "" },
            { name: "X-Team", value: "${TEAM}" },
          ],
        },
      },
      dropped: ["oauth", "the credentials in the URL"],
    },
    {
      agents: ["claude"],
      server: {
        name: "notes",
        project,
        transport: {
          type: "stdio",
          command: "notes-mcp",
          args: ["--root", "${HOME}"],
          env: [
            { name: "KEY", set: "" },
            { name: "MODE", value: "" },
          ],
        },
      },
      dropped: ["variables outside the environment"],
    },
    {
      agents: ["codex"],
      server: {
        name: "search",
        transport: {
          type: "http",
          url: "https://search.example/mcp",
          headers: [
            { name: "X-Key", set: "" },
            { name: "Authorization", value: "Bearer ${SEARCH_TOKEN}" },
            { name: "X-Region", value: "${REGION:-}" },
          ],
        },
      },
      dropped: ["startup_timeout_sec"],
    },
    {
      agents: ["codex"],
      server: {
        name: "files",
        transport: {
          type: "stdio",
          command: "files-mcp",
          args: [],
          env: [
            { name: "TOKEN", set: "" },
            { name: "PATH_EXTRA", value: "${PATH_EXTRA:-}" },
          ],
        },
      },
      dropped: [],
    },
  ]);
  expect(JSON.stringify(servers)).not.toContain("secret");
  expect(await Promise.all([Bun.file(files.claude).text(), Bun.file(files.codex).text()])).toEqual(
    before,
  );
  // The form opens with the value missing, and wants it before it saves.
  const [tracker] = servers;
  const draft = draftOf(tracker.server);
  expect(serverProblem(inputOf(draft), [])).toMatchObject({ field: "value", index: 0 });
  draft.values[0].value = "Bearer typed";
  expect(serverProblem(inputOf(draft), [])).toBeUndefined();
});

test("lists a server both agents have once", async () => {
  await Bun.write(files.claude, '{"mcpServers":{"docs":{"command":"docs-mcp","args":["-q"]}}}');
  await Bun.write(files.codex, '[mcp_servers.docs]\ncommand = "docs-mcp"\nargs = ["-q"]\n');
  expect(await findServers(files, [])).toMatchObject([{ agents: ["claude", "codex"] }]);
});

test("a missing or damaged file names no server, and nothing is read without files", async () => {
  await Bun.write(files.claude, "{ damaged");
  expect(await findServers(files, [])).toEqual([]);
  expect(await findServers(undefined, [])).toEqual([]);
  expect(agentConfigs({ CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x" }, home)).toEqual({
    claude: join("/c", ".claude.json"),
    codex: join("/x", "config.toml"),
  });
});
