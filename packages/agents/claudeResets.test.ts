import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAccount, claudeResets } from "./claudeResets";
import { readLimitsWith, redeemer } from "./limits";

const now = Date.UTC(2026, 11, 22);
const grant = (patch: object) => ({ id: "grant_a", resets_left: 1, usable_now: true, ...patch });
// Answers --version with Bun's own, which is as good a version as any.
const cli = [process.execPath];
let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "claude-resets-"));
  await Bun.write(join(folder, ".credentials.json"), '{"claudeAiOauth":{"accessToken":"secret"}}');
  await Bun.write(join(folder, ".claude.json"), '{"oauthAccount":{"organizationUuid":"org-1"}}');
});
afterAll(() => rm(folder, { recursive: true, force: true }));

test("each kind of reset is offered with its own grant, and only what can be used now", () => {
  const resets = claudeResets(
    {
      eligible: true,
      grants: [
        grant({ id: "weekly_a", clears: ["seven_day"], ends_at: "2026-12-30T00:00:00Z" }),
        grant({ id: "fable_a", gives_back_weekly: true, clears: ["seven_day_overage_included"] }),
        grant({ id: "fable_b", gives_back_weekly: true, type: "weekly", resets_left: 2 }),
        grant({ id: "session_a", type: "session" }),
        grant({ id: "spent", resets_left: 0 }),
        grant({ id: "over", ends_at: "2026-12-01T00:00:00Z" }),
        grant({ id: "garbled", ends_at: "soon" }),
        grant({ id: "paused", paused: true }),
        grant({ id: "later", usable_now: false }),
        grant({ id: "../escape" }),
        null,
      ],
    },
    now,
  );
  expect(resets?.count).toBe(5);
  expect(resets?.options?.map((o) => [o.id, o.label, o.count, o.expiresAt])).toEqual([
    ["session_a", "5-hour reset", 1, undefined],
    ["weekly_a", "Weekly reset", 1, Date.UTC(2026, 11, 30)],
    ["fable_a", "Fable reset", 3, undefined],
  ]);
  expect(claudeResets({ eligible: true, grants: [] })).toEqual({ count: 0, options: [] });
  for (const none of [undefined, null, "x", { eligible: false, grants: [grant({})] }])
    expect(claudeResets(none)).toBeUndefined();
});

test("resets are read and claimed with the CLI's sign-in, at Anthropic's API only", async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  const account = claudeAccount(folder, async (url, init) => {
    sent.push({ url, init });
    return Response.json(
      init.method === "POST"
        ? { result: "reset" }
        : { cedar_ember: { eligible: true, grants: [grant({})] } },
    );
  });
  const resets = await account.resets(cli);
  expect(resets).toMatchObject({ count: 1, options: [{ id: "grant_a" }] });
  expect(JSON.stringify(resets)).not.toContain("secret");
  expect(await account.claim(cli, "grant_a", "key-1")).toBe("reset");
  expect(sent.map(({ url }) => url)).toEqual([
    "https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1",
    "https://api.anthropic.com/api/organizations/org-1/reset_rate_limits",
  ]);
  for (const { init } of sent)
    expect(init).toMatchObject({
      redirect: "error",
      headers: {
        authorization: "Bearer secret",
        "user-agent": `claude-cli/${Bun.version} (external, cli)`,
      },
    });
  expect(JSON.parse(String(sent[1].init.body))).toEqual({
    program: "cedar_ember",
    grant_id: "grant_a",
    request_id: "key-1",
  });
});

test("a rate limit does not hide the resets last read, until one is claimed", async () => {
  let limited = false;
  const { resets, claim } = claudeAccount(folder, async (_, init) => {
    if (init.method === "POST") return Response.json({ result: "reset" });
    if (limited) return new Response("", { status: 429 });
    return Response.json({ cedar_ember: { eligible: true, grants: [grant({})] } });
  });
  const read = async () => {
    const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
    const find = (provider: string) =>
      provider === "claude" ? [process.execPath, fake, provider, "limits"] : undefined;
    const [report] = await readLimitsWith(find, undefined, (_, signal) => resets(cli, signal));
    return "windows" in report ? report.resets : report.error;
  };
  expect(await read()).toMatchObject({ count: 1 });
  limited = true;
  expect(await read()).toMatchObject({ count: 1 });
  await claim(cli, "grant_a", "key-1");
  expect(await read()).toBe("unread");
});

test("without a sign-in nothing is sent", async () => {
  const account = claudeAccount(join(folder, "missing"), () => {
    throw Error("sent");
  });
  await expect(account.resets(cli)).rejects.toThrow("Sign in to Claude again");
  await expect(account.claim(cli, "grant_a", "key")).rejects.toThrow("Sign in to Claude again");
});

test("an unconfirmed claim is repeated under its key, a refused one is not", async () => {
  const keys: string[] = [];
  let answer = () => Response.json({ result: "unavailable" });
  const { claim } = claudeAccount(folder, async (_, init) => {
    keys.push(JSON.parse(String(init.body)).request_id);
    return answer();
  });
  const redeem = redeemer(() => cli, { codex: claim, claude: claim });
  const use = (credit = "grant_a") => redeem("claude", credit);
  await expect(use()).rejects.toThrow("Claude Code did not confirm the reset.");
  answer = () => new Response("", { status: 500 });
  await expect(use()).rejects.toThrow("Claude Code did not confirm the reset.");
  answer = () => Response.json({ result: "cooldown" });
  await expect(use("grant_b")).rejects.toThrow("cooling down");
  await expect(use()).rejects.toThrow("cooling down");
  answer = () => Response.json({ result: "not_limited" });
  expect(await use()).toBe("nothingToReset");
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
  expect(keys[3]).toBe(keys[0]);
  expect(keys[4]).not.toBe(keys[0]);
});
