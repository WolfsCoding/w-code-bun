import { homedir } from "node:os";
import { join } from "node:path";

type Status = { signedIn?: boolean; user?: string; plan?: string };
/** How the app installs, signs in to and updates a provider's CLI. What is absent it cannot do. */
export type CliSetup = {
  /** Where the installer puts the command. A running app does not see a PATH that it changed. */
  folders: () => string[];
  /** The vendor's own installer, as the shell line its documentation gives. */
  install?: { url: string; line: (url: string) => string };
  signIn: { label: string; args: string[] }[];
  signOut?: string[];
  /** Asks the CLI about its sign-in. It must not start a session. */
  status?: { args: string[]; read: (output: string, code: number) => Status };
  /** The CLI's own updater, which knows how the CLI was installed. */
  update?: string[];
  latest?: { url: string; read: (body: string) => string };
};

export type CliAction = {
  kind: "install" | "reinstall" | "update" | "signIn" | "signOut";
  label: string;
  /** Exactly what is started. */
  command: string;
  /** What an installer runs in PowerShell or a shell, as one would type it there. */
  line?: string;
  /** Where what it runs or downloads comes from. */
  source: string;
  /** The account's folder, as the CLI gets it. */
  folder?: string;
};
export type CliInfo = Status & {
  version?: string;
  /** The newest release, where the vendor lists it. */
  latest?: string;
  actions: CliAction[];
};
/** The last command started from Settings. `version` rises with every change. */
export type CliRun = {
  version: number;
  account: string;
  label: string;
  status: "running" | "done" | "failed";
  /** Whether it reads what the user types. */
  input: boolean;
  output: string;
  problem?: string;
};

const windows = process.platform === "win32";
// Read from the environment first, so a process with another home folder stays in it.
const home = () => (windows ? process.env.USERPROFILE : process.env.HOME) || homedir();
export const homeFolder = (...path: string[]) => join(home(), ...path);
export const localBin = () => homeFolder(".local", "bin");
export const appData = (...path: string[]) =>
  join(process.env.LOCALAPPDATA || join(home(), "AppData", "Local"), ...path);

export const claudeCli: CliSetup = {
  folders: () => [localBin()],
  install: windows
    ? { url: "https://claude.ai/install.ps1", line: (url) => `irm ${url} | iex` }
    : { url: "https://claude.ai/install.sh", line: (url) => `curl -fsSL ${url} | bash` },
  signIn: [
    { label: "Sign in with a Claude subscription", args: ["auth", "login", "--claudeai"] },
    { label: "Sign in with Anthropic Console", args: ["auth", "login", "--console"] },
    { label: "Sign in with SSO", args: ["auth", "login", "--sso"] },
  ],
  signOut: ["auth", "logout"],
  status: {
    args: ["auth", "status", "--json"],
    read(output) {
      const { loggedIn, email, subscriptionType } = JSON.parse(output);
      return {
        ...(typeof loggedIn === "boolean" && { signedIn: loggedIn }),
        ...(typeof email === "string" && { user: email }),
        ...(typeof subscriptionType === "string" &&
          subscriptionType.trim() && { plan: subscriptionType.trim() }),
      };
    },
  },
  update: ["update"],
  latest: {
    url: "https://downloads.claude.ai/claude-code-releases/latest",
    read: (body) => body,
  },
};

export const codexCli: CliSetup = {
  folders: () => [windows ? appData("Programs", "OpenAI", "Codex", "bin") : localBin()],
  install: windows
    ? {
        url: "https://chatgpt.com/codex/install.ps1",
        line: (url) => `$env:CODEX_NON_INTERACTIVE='1'; irm ${url} | iex`,
      }
    : {
        url: "https://chatgpt.com/codex/install.sh",
        line: (url) => `curl -fsSL ${url} | CODEX_NON_INTERACTIVE=1 sh`,
      },
  signIn: [
    { label: "Sign in with ChatGPT", args: ["login"] },
    { label: "Sign in with a code on another device", args: ["login", "--device-auth"] },
  ],
  signOut: ["logout"],
  status: {
    args: ["login", "status"],
    // It also fails for a broken configuration, which says nothing about the sign-in.
    read: (output, code) =>
      code === 0 ? { signedIn: true } : /not logged in/i.test(output) ? { signedIn: false } : {},
  },
  update: ["update"],
  latest: {
    url: "https://registry.npmjs.org/@openai/codex/latest",
    read: (body) => JSON.parse(body).version,
  },
};
