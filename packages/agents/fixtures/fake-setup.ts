import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What a fake CLI answers about itself. Its version is in the file FAKE_CLI_VERSION names, and its
 * sign-in in the account's folder. Resolves to false for every other command.
 */
export async function fakeSetup(provider: string, args: string[], lines: AsyncIterator<string>) {
  const command = args.join(" ");
  const versionFile = process.env.FAKE_CLI_VERSION ?? "";
  const { CLAUDE_CONFIG_DIR, CODEX_HOME, GROK_HOME } = process.env;
  const folder =
    provider === "claude" ? CLAUDE_CONFIG_DIR : provider === "grok" ? GROK_HOME : CODEX_HOME;
  const signIn = join(folder ?? ".", "fake-sign-in");
  if (command === "--version")
    console.log(existsSync(versionFile) ? readFileSync(versionFile, "utf8") : "1.0.0 (Fake)");
  else if (command === "update") {
    process.stdout.write("Downloading 10%\rDownloading 100%\r\n");
    // The test holds an update open until it removes this file.
    while (existsSync(versionFile + ".hold")) await Bun.sleep(20);
    writeFileSync(versionFile, "2.0.0 (Fake)");
    console.log(`Updated ${folder ?? "without an account folder"}`);
  } else if (
    command === "acp --login" ||
    command.startsWith("auth login") ||
    command.startsWith("login --") ||
    command === "login"
  ) {
    console.log("\x1b[1mOpen this link to sign in:\x1b[0m https://claude.ai/oauth/authorize?code=true");
    process.stdout.write("Paste the code here > ");
    const code = (await lines.next()).value;
    console.log(`Checking ${code}`);
    if (!code?.startsWith("good")) {
      console.error("Invalid code");
      process.exit(1);
    }
    appendFileSync(signIn, "sam@example.com");
    console.log("Signed in.");
  } else if (command === "auth logout" || command === "logout") rmSync(signIn, { force: true });
  else if (command.startsWith("auth status")) {
    const loggedIn = existsSync(signIn);
    console.log(JSON.stringify({ loggedIn, ...(loggedIn && { email: readFileSync(signIn, "utf8") }) }));
  } else if (command === "login status") {
    if (!existsSync(signIn)) {
      console.error("Not logged in");
      process.exit(1);
    }
    console.error("Logged in using ChatGPT");
  } else if (command === "whoami --format json") console.log('{"email":"sam@example.com"}\nRegion: us');
  else if (command === "models")
    console.log(existsSync(signIn) ? "You are logged in with grok.com." : "You are not authenticated.");
  else if (command === "status --json") console.log('{"auth":"missing"}');
  else return false;
  return true;
}
