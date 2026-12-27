import { delimiter } from "node:path";
import { agents } from "..";
import { cliProviders } from "../providers";
import { shim } from "./program";
import { fakeRegistry } from "./registry";

/** Serves installers that write a fake CLI where the real ones would, and the newest version. */
export function fakeSource() {
  const asked: string[] = [];
  const registry = fakeRegistry();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { pathname, origin } = new URL(request.url);
      asked.push(pathname);
      const listed = await registry.answer(decodeURIComponent(pathname), origin);
      if (listed) return listed;
      if (pathname.endsWith("/latest"))
        return pathname.includes("npmjs")
          ? Response.json({ version: "2.0.0" })
          : new Response("2.0.0\n");
      if (pathname === "/opencode.ai/install") {
        // The one installer that is a Bash script on Windows too.
        const file = "$HOME/.opencode/bin/opencode" + (process.platform === "win32" ? ".cmd" : "");
        return new Response(`echo "Installing opencode"
mkdir -p "$HOME/.opencode/bin"
cat > "${file}" <<'SHIM'
${shim("opencode", "account").replaceAll("\r", "")}SHIM
chmod +x "${file}"
`);
      }
      const provider = pathname.includes("codex")
        ? "codex"
        : pathname.includes("antigravity")
          ? "antigravity"
          : pathname.startsWith("/x.ai")
            ? "grok"
            : "claude";
      const command = provider === "antigravity" ? "agy" : provider;
      if (pathname.endsWith("install.ps1")) {
        const folder =
          provider === "codex"
            ? "$env:LOCALAPPDATA\\Programs\\OpenAI\\Codex\\bin"
            : provider === "antigravity"
              ? "$env:LOCALAPPDATA\\agy\\bin"
              : provider === "grok"
                ? "$env:USERPROFILE\\.grok\\bin"
                : "$env:USERPROFILE\\.local\\bin";
        return new Response(
          `Write-Output "Installing ${provider}"
New-Item -ItemType Directory -Force "${folder}" | Out-Null
Set-Content "${folder}\\${command}.cmd" '${shim(provider, "account").trim()}'
`,
        );
      }
      const bin = provider === "grok" ? "$HOME/.grok/bin" : "$HOME/.local/bin";
      if (pathname.endsWith("install.sh"))
        return new Response(`echo "Installing ${provider}"
mkdir -p "${bin}"
cat > "${bin}/${command}" <<'SHIM'
${shim(provider, "account")}SHIM
chmod +x "${bin}/${command}"
`);
      return new Response("Not found", { status: 404 });
    },
  });
  return {
    asked,
    /** The ACP Registry. Its `version` is the newest one of the agent Parrot. */
    registry: registry.state,
    redirect: (url: string) => url.replace("https://", server.url.href),
    stop: () => server.stop(true),
  };
}

const commands = cliProviders.map((id) => agents[id].command);

/** Points this process at an empty home folder and a PATH without the CLIs of this computer. */
export function withoutClis(home: string) {
  const changes: Record<string, string | undefined> = {
    USERPROFILE: home,
    HOME: home,
    LOCALAPPDATA: home,
    BUN_INSTALL_CACHE_DIR: home + "/test-package-cache",
    CLAUDE_CONFIG_DIR: home,
    CODEX_HOME: home,
    GROK_HOME: home,
    XAI_API_KEY: undefined,
    PATH: (process.env.PATH ?? "")
      .split(delimiter)
      .filter((PATH) => !commands.some((name) => Bun.which(name, { PATH })))
      .join(delimiter),
  };
  const before = Object.fromEntries(Object.keys(changes).map((name) => [name, process.env[name]]));
  Object.assign(process.env, changes);
  return () => {
    for (const [name, value] of Object.entries(before))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  };
}
