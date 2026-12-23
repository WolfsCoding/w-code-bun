import { delimiter } from "node:path";
import { shim } from "./program";

/** Serves installers that write a fake CLI where the real ones would, and the newest version. */
export function fakeSource() {
  const asked: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { pathname } = new URL(request.url);
      asked.push(pathname);
      if (pathname.endsWith("/latest"))
        return pathname.includes("npmjs")
          ? Response.json({ version: "2.0.0" })
          : new Response("2.0.0\n");
      const provider = pathname.includes("codex") ? "codex" : "claude";
      if (pathname.endsWith("install.ps1")) {
        const folder =
          provider === "codex"
            ? "$env:LOCALAPPDATA\\Programs\\OpenAI\\Codex\\bin"
            : "$env:USERPROFILE\\.local\\bin";
        return new Response(
          `Write-Output "Installing ${provider}"
New-Item -ItemType Directory -Force "${folder}" | Out-Null
Set-Content "${folder}\\${provider}.cmd" '${shim(provider, "account").trim()}'
`,
        );
      }
      if (pathname.endsWith("install.sh"))
        return new Response(`echo "Installing ${provider}"
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/${provider}" <<'SHIM'
${shim(provider, "account")}SHIM
chmod +x "$HOME/.local/bin/${provider}"
`);
      return new Response("Not found", { status: 404 });
    },
  });
  return {
    asked,
    redirect: (url: string) => url.replace("https://", server.url.href),
    stop: () => server.stop(true),
  };
}

/** Points this process at an empty home folder and a PATH without the CLIs of this computer. */
export function withoutClis(home: string) {
  const changes: Record<string, string | undefined> = {
    USERPROFILE: home,
    HOME: home,
    LOCALAPPDATA: home,
    CLAUDE_CONFIG_DIR: home,
    CODEX_HOME: home,
    PATH: (process.env.PATH ?? "")
      .split(delimiter)
      .filter((PATH) => !["claude", "codex"].some((name) => Bun.which(name, { PATH })))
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
