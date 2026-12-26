import assert from "node:assert/strict";
import { delimiter, dirname, join, resolve } from "node:path";

type Answer = { stdout?: string; stderr?: string; code?: number };
/** Which token `gh` sends where, as its own rules decide. */
export type Call = { host: string; token: string; args: string[]; input: string };
const variables = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

/**
 * A stand-in for gh, first on PATH, that is signed in to these hosts. The first account of a host
 * is the active one, and the token of `sam` on `github.com` is `sam@github.com`.
 */
export async function fakeGh(
  folder: string,
  hosts: Record<string, string[]>,
  answer: (call: Call) => Answer | Promise<Answer>,
) {
  const calls: Call[] = [];
  function tokenFor(host: string, env: Record<string, string>, login?: string) {
    if (login) return hosts[host]?.includes(login) ? `${login}@${host}` : undefined;
    const cloud = host === "github.com" || host.endsWith(".ghe.com");
    const [first, second] = cloud ? variables : variables.slice(2);
    return env[first] ?? env[second] ?? (hosts[host] && `${hosts[host][0]}@${host}`);
  }
  async function run(args: string[], input: string, env: Record<string, string>): Promise<Answer> {
    const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const host = flag("--hostname") ?? "github.com";
    const command = args.slice(0, 2).join(" ");
    if (args[0] === "--version") return { stdout: "gh version 2.91.0 (2026-11-02)" };
    if (args[0] === "api") {
      const token = tokenFor(host, env);
      if (!token) return { stderr: "gh: To get started, run gh auth login", code: 4 };
      const call = { host, token, args, input };
      calls.push(call);
      return answer(call);
    }
    if (command === "auth token") {
      const token = tokenFor(host, env, flag("--user"));
      return token ? { stdout: token + "\n" } : { stderr: "no oauth token found", code: 1 };
    }
    if (command === "auth status" && args.includes("--json")) {
      const entry = (host: string, login: string, i: number) => {
        return { state: "success", active: !i, host, login, tokenSource: "keyring", scopes: "repo" };
      };
      const all = Object.entries(hosts).map(([host, logins]) => [
        host,
        logins.map((login, i) => entry(host, login, i)),
      ]);
      return { stdout: JSON.stringify({ hosts: Object.fromEntries(all) }) };
    }
    if (command === "auth status" && hosts[host])
      return { stdout: `${host}\n  ✓ Logged in to ${host} account ${hosts[host][0]} (keyring)` };
    return { stderr: "The stand-in for gh does not know this.", code: 1 };
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      // The host looks at every local port for dev servers.
      if (request.method !== "POST") return new Response(null, { status: 404 });
      const { args, input, env } = await request.json();
      return Response.json({ stdout: "", stderr: "", code: 0, ...(await run(args, input, env)) });
    },
  });
  await Bun.write(
    join(folder, "gh.ts"),
    `const input = process.argv.includes("--input") ? await Bun.stdin.text() : "";
const env = Object.fromEntries(${JSON.stringify(variables)}.flatMap((name) => process.env[name] ? [[name, process.env[name]]] : []));
const answer = await (await fetch(${JSON.stringify(server.url.href)}, {
  method: "POST",
  body: JSON.stringify({ args: process.argv.slice(2), input, env }),
})).json();
process.stdout.write(answer.stdout);
process.stderr.write(answer.stderr);
process.exitCode = answer.code;
`,
  );
  const [source, program] = [join(folder, "gh.ts"), join(folder, "gh")];
  const built = Bun.spawnSync([process.execPath, "build", "--compile", source, "--outfile", program]);
  assert.equal(built.exitCode, 0, built.stderr.toString());
  const before = process.env.PATH;
  process.env.PATH = folder + delimiter + before;
  const found = Bun.which("gh", { PATH: process.env.PATH });
  assert.equal(found && dirname(resolve(found)), resolve(folder), "The stand-in for gh is not in use.");
  return {
    hosts,
    calls,
    close() {
      process.env.PATH = before;
      return server.stop(true);
    },
  };
}
