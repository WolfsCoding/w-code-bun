import { homedir } from "node:os";
import { join } from "node:path";
import { commandLine, envOf, toLaunch, type Launch } from "./launch";
import type { ResetCredits, ResetOption, ResetOutcome } from "./limits";

const API = "https://api.anthropic.com";
const PROGRAM = "cedar_ember";
const GRANT = /^[a-z0-9_-]{1,40}$/;

type How = string[] | Launch;
type Json = Record<string, unknown>;
const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The claim was answered, so the next one is a new claim. */
export class SettledError extends Error {}

// Claude Code's own names for what a reset refills, in the order it lists them.
const kinds = {
  session: { label: "5-hour reset", description: "Refills your 5-hour limit." },
  weekly: { label: "Weekly reset", description: "Refills your weekly limit." },
  fable: {
    label: "Fable reset",
    description:
      "Refills your Fable allowance and gives back what Fable used on your weekly limit. It doesn't reset your whole week.",
  },
  full: { label: "Full reset", description: "Refills your 5-hour and weekly limits." },
};
type Kind = keyof typeof kinds;
function kindOf({ type, clears, gives_back_weekly }: Json): Kind {
  if (gives_back_weekly === true) return "fable";
  if (type === "session" || type === "weekly" || type === "full") return type;
  const limits = Array.isArray(clears) ? clears : [];
  const session = limits.includes("five_hour");
  const other = limits.some((limit) => limit !== "five_hour");
  return session === other ? "full" : session ? "session" : "weekly";
}

/** The resets that can be used now. Undefined when Claude offers this account none. */
export function claudeResets(block: unknown, now = Date.now()): ResetCredits | undefined {
  const { eligible, grants } = record(block);
  if (eligible !== true) return;
  const options = new Map<Kind, ResetOption>();
  for (const grant of (Array.isArray(grants) ? grants : []).map(record)) {
    const { id, resets_left: left, ends_at: ends } = grant;
    if (typeof id !== "string" || !GRANT.test(id)) continue;
    if (typeof left !== "number" || !Number.isInteger(left) || left < 1) continue;
    if (grant.paused || grant.usable_now !== true) continue;
    const expiresAt = ends == null ? undefined : Date.parse(String(ends));
    if (expiresAt !== undefined && !(expiresAt > now)) continue;
    const kind = kindOf(grant);
    const option = options.get(kind);
    if (option) option.count += left;
    else options.set(kind, { id, ...kinds[kind], count: left, ...(expiresAt && { expiresAt }) });
  }
  const listed = (Object.keys(kinds) as Kind[]).flatMap((kind) => options.get(kind) ?? []);
  return { count: listed.reduce((sum, option) => sum + option.count, 0), options: listed };
}

const file = async (path: string): Promise<Json> =>
  record(
    await Bun.file(path)
      .json()
      .catch(() => ({})),
  );

/**
 * Claude's banked resets. The CLI offers them only on its interactive /usage screen, so these are
 * the requests that screen makes, with the CLI's own sign-in and its name: the API offers resets
 * to no other client. The token goes to Anthropic's API only and never leaves this module.
 */
export function claudeAccount(
  folder = process.env.CLAUDE_CONFIG_DIR?.trim() || undefined,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const token = async () => {
    const { claudeAiOauth } = await file(
      join(folder ?? join(homedir(), ".claude"), ".credentials.json"),
    );
    return text(record(claudeAiOauth).accessToken);
  };
  async function request(executable: How, path: string, signal?: AbortSignal, body?: Json) {
    const bearer = await token();
    if (!bearer) throw new SettledError("Sign in to Claude again to use resets.");
    const launch = toLaunch(executable);
    const child = Bun.spawn(commandLine(launch, ["--version"]), {
      env: envOf(launch),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 10000,
      signal,
    });
    const version = /^\d+\.\d+\.\d+/.exec(await new Response(child.stdout).text())?.[0];
    if (!version) throw new SettledError("Claude Code did not say its version.");
    const timeout = AbortSignal.timeout(body ? 25000 : 10000);
    return send(API + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        authorization: "Bearer " + bearer,
        "anthropic-beta": "oauth-2025-04-20",
        "user-agent": `claude-cli/${version} (external, cli)`,
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  }
  // The usage endpoint soon answers 429, as every client of the account asks it. What it last
  // said is kept for that, until a claim.
  let last: ResetCredits | undefined;
  const signedIn = async () =>
    record((await file(join(folder ?? homedir(), ".claude.json"))).oauthAccount);
  return {
    email: async () => text((await signedIn()).emailAddress),
    async resets(executable: How, signal?: AbortSignal) {
      const path = `/api/oauth/usage?${PROGRAM}=1&skip_spend=1`;
      const response = await request(executable, path, signal);
      if (response.status === 429 && last) return last;
      if (!response.ok) throw Error("No resets");
      return (last = claudeResets(record(await response.json())[PROGRAM]));
    },
    /** `key` names the claim: sent again, it cannot use a second reset. */
    async claim(
      executable: How,
      grant: string | undefined,
      key: string,
      signal?: AbortSignal,
    ): Promise<ResetOutcome> {
      if (!grant || !GRANT.test(grant)) throw new SettledError("Unknown reset.");
      const organization = text((await signedIn()).organizationUuid);
      if (!organization) throw new SettledError("Sign in to Claude again to use resets.");
      const path = `/api/organizations/${encodeURIComponent(organization)}/reset_rate_limits`;
      const body = { program: PROGRAM, grant_id: grant, request_id: key };
      last = undefined;
      const response = await request(executable, path, signal, body);
      if (response.status === 429)
        throw new SettledError("Claude is rate limiting resets. Try again soon.");
      if (response.status === 401 || response.status === 403)
        throw new SettledError("Sign in to Claude again to use resets.");
      const { result } = response.ok ? record(await response.json()) : {};
      switch (result) {
        case "reset":
          return "reset";
        case "not_limited":
          return "nothingToReset";
        case "already_used":
          return "alreadyRedeemed";
        case "ineligible":
          return "noCredit";
        case "cooldown":
          throw new SettledError("Claude resets are cooling down. Try again later.");
      }
      throw Error("No outcome");
    },
  };
}
