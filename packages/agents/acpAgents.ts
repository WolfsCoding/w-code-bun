import { acpProvider } from "./acp";
import { appData, homeFolder, localBin } from "./clis";
import { grokArgs, grokExtras, grokStatus } from "./grokAcp";
import { openCodeEnv, openCodeExtras, SUPERVISED } from "./opencodeAcp";

const windows = process.platform === "win32";
const shell = (url: string) => ({ url, line: (from: string) => `curl -fsSL ${from} | bash` });
const powershell = (url: string) => ({ url, line: (from: string) => `irm ${from} | iex` });

// Agents, options and values as T3 Code's provider-kiro, provider-fx and Antigravity drivers use them.
export const antigravity = acpProvider({
  provider: "antigravity",
  command: "agy",
  args: ["acp"],
  signIn: "oauth-personal",
  // It has no mode without questions. Full access answers them.
  mode: {
    option: "mode",
    values: { "approval-required": ["default"], auto: ["auto"], "full-access": ["default"] },
  },
  cli: {
    folders: () => [windows ? appData("agy", "bin") : localBin()],
    install: windows
      ? powershell("https://antigravity.google/cli/install.ps1")
      : shell("https://antigravity.google/cli/install.sh"),
    signIn: [{ label: "Sign in with Google", args: ["acp", "--login"] }],
    update: ["update"],
  },
});

export const kiro = acpProvider({
  provider: "kiro",
  command: "kiro-cli",
  args: ["acp", "--agent-engine=v3", "--auth-method=cli"],
  mode: {
    option: "autopilot",
    values: { "approval-required": ["off"], "full-access": ["on"] },
  },
  steer: { method: "_session/steer", field: "message" },
  cli: {
    folders: () => [localBin()],
    install: windows
      ? powershell("https://cli.kiro.dev/install.ps1")
      : shell("https://cli.kiro.dev/install"),
    signIn: [{ label: "Sign in to Kiro", args: ["login"] }],
    status: {
      args: ["whoami", "--format", "json"],
      read(output, code) {
        if (code !== 0) return output.includes('"account":null') ? { signedIn: false } : {};
        // An Identity Center sign-in adds lines that are not JSON.
        const { email } = JSON.parse(output.split("\n", 1)[0]);
        return { signedIn: true, ...(typeof email === "string" && { user: email }) };
      },
    },
  },
});

export const fx = acpProvider({
  provider: "fx",
  command: "fx",
  args: ["acp"],
  // fx 0.0.13 calls its automatic review "code" and has no mode for Full access.
  mode: {
    option: "mode",
    values: {
      "approval-required": ["ask"],
      auto: ["auto", "code"],
      "full-access": ["full-access"],
    },
  },
  cli: {
    folders: () => [localBin()],
    install: windows ? undefined : shell("https://fx.sh/setup.sh"),
    signIn: [{ label: "Sign in to fx", args: ["login"] }],
    status: {
      args: ["status", "--json"],
      read(output) {
        const { auth } = JSON.parse(output);
        return typeof auth === "string" ? { signedIn: auth !== "missing" } : {};
      },
    },
    update: ["upgrade"],
    latest: { url: "https://releases.fx.sh/latest.txt", read: (body) => body },
  },
});

export const opencode = acpProvider({
  provider: "opencode",
  command: "opencode",
  args: ["acp"],
  env: openCodeEnv,
  extras: openCodeExtras,
  // Its modes are the agents it is set up with.
  mode: {
    option: "mode",
    values: { "approval-required": [SUPERVISED], "full-access": ["build"] },
  },
  cli: {
    folders: () => [homeFolder(".opencode", "bin")],
    // The installer is for Bash only, which comes with Git for Windows.
    install: windows
      ? {
          url: "https://opencode.ai/install",
          line: (from) =>
            `& (Join-Path (git --exec-path) '..\\..\\..\\bin\\bash.exe') -c 'curl -fsSL ${from} | bash'`,
        }
      : shell("https://opencode.ai/install"),
    // `opencode auth login` is a menu, which needs a terminal.
    signIn: [],
    update: ["upgrade"],
  },
});

export const grok = acpProvider({
  provider: "grok",
  command: "grok",
  args: grokArgs,
  signIn: ({ XAI_API_KEY }) => (XAI_API_KEY?.trim() ? "xai.api_key" : "cached_token"),
  steer: { method: "_x.ai/interject", field: "text" },
  extras: grokExtras,
  cli: {
    folders: () => [homeFolder(".grok", "bin")],
    install: windows
      ? powershell("https://x.ai/cli/unified/install.ps1")
      : shell("https://x.ai/cli/unified/install.sh"),
    signIn: [
      { label: "Sign in with xAI", args: ["login"] },
      { label: "Sign in with a code on another device", args: ["login", "--device-auth"] },
    ],
    signOut: ["logout"],
    status: { args: ["models"], read: grokStatus },
    update: ["update"],
    latest: {
      url: "https://registry.npmjs.org/@xai-official/grok/latest",
      read: (body) => JSON.parse(body).version,
    },
  },
});

/** An agent the user adds with its program and arguments. */
export const acp = acpProvider({
  provider: "acp",
  command: "",
  args: [],
  cli: { folders: () => [], signIn: [] },
});
