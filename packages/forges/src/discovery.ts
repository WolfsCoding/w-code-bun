import { Effect } from "effect";
import { ForgeCommand, commandLayer } from "./command";
import { runProvider } from "./operation";
import { identify } from "./connect";
import { services, hostOf } from "./services";
import type { Fetch } from "./http";
import type { SavedAccount } from "./accounts";

// Discover sign-ins for fixed public services. A remote must never select the recipient of
// an environment token. The names and CLI protocols follow T3 Code's credentials adapters.
export const discoverable = ["gitlab", "gitcafe", "tanstack", "bitbucket"] as const;
type Service = (typeof discoverable)[number];
type Run = (cli: string, args: string[], input?: string) => Promise<string>;
const run: Run = (cli, args, input) =>
  runProvider(
    Effect.gen(function* () {
      const command = yield* ForgeCommand;
      const executable = command.which(cli);
      if (!executable) return "";
      const env = {
        ...process.env,
        GITLAB_TOKEN: "",
        GITLAB_ACCESS_TOKEN: "",
        OAUTH_TOKEN: "",
        CI_JOB_TOKEN: "",
        GLAB_ENABLE_CI_AUTOLOGIN: "false",
        SRC_TOKEN: "",
        SRC_NO_TELEMETRY: "1",
        CAFE_TOKEN: "",
        CAFE_NO_UPDATE_CHECK: "1",
        GIT_TERMINAL_PROMPT: "0",
      };
      const { code, out } = yield* command.run({ executable, args, env, input, timeout: 5000 });
      return code === 0 ? out.trim() : "";
    }).pipe(Effect.provide(commandLayer)),
  );

export async function serverAccount(
  service: Service,
  request?: Fetch,
  env: NodeJS.ProcessEnv = process.env,
  cli: Run = run,
) {
  const site = services[service].site!;
  const host = hostOf(site);
  let token: string | undefined, email: string | undefined, source: string;
  switch (service) {
    case "bitbucket":
      token = env.W_CODE_BITBUCKET_ACCESS_TOKEN;
      source = "W_CODE_BITBUCKET_ACCESS_TOKEN";
      if (!token && env.W_CODE_BITBUCKET_EMAIL) {
        email = env.W_CODE_BITBUCKET_EMAIL;
        token = env.W_CODE_BITBUCKET_API_TOKEN;
        source = "W_CODE_BITBUCKET_API_TOKEN";
      }
      break;
    case "gitlab": {
      source = "glab";
      const read = (...args: string[]) => cli("glab", ["config", "get", "token", ...args]);
      token = await read("--host", host);
      if (token && token === (await read())) return;
      break;
    }
    case "gitcafe":
    case "tanstack": {
      const cafe = service === "gitcafe";
      const prefix = cafe ? "CAFE" : "SRC";
      source = prefix + "_TOKEN";
      const configured = env[prefix + "_HOST"]
        ?.trim()
        .toLowerCase()
        .replace(/^https:\/\//, "")
        .replace(/(\/api)?\/?$/, "");
      if (!configured || configured === host) token = env[source]?.trim();
      if (!token) {
        source = cafe ? "cafe" : "src";
        token = cafe
          ? (
              await cli(
                "cafe",
                ["auth", "http", "credential", "--host", site + "/api", "get"],
                "protocol=https\nhost=" + host + "\n\n",
              )
            ).match(/^password=([^\r\n]+)/m)?.[1]
          : await cli("src", ["auth", "token", "--hostname", host]);
      }
    }
  }
  if (!token || !/^[!-~]+$/.test(token)) return;
  const owner =
    service === "bitbucket" && !email
      ? { login: "Access token" }
      : await identify(service, { site, token, email }, request);
  const id = "server-" + service;
  const account: SavedAccount = { id, secret: id, service, site, ...owner, email, source };
  return { account, token };
}
