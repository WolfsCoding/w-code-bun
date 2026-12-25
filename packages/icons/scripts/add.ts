// Adds solid LunIcons to src/paths.json by their name on https://lunicons.app.
// LUNICONS_KEY=... bun run --cwd packages/icons add heart bell
const file = Bun.file(new URL("../src/paths.json", import.meta.url));
const paths: Record<string, string> = (await file.exists()) ? await file.json() : {};

for (const name of process.argv.slice(2)) {
  const response = await fetch(`https://lunicons.app/api/v1/icons/${name}?style=solid&format=svg`, {
    headers: { Authorization: `Bearer ${process.env.LUNICONS_KEY}` },
  });
  const { code, message } = (await response.json()) as { code?: string; message?: string };
  const drawn = [...(code ?? "").matchAll(/<path d="([^"]+)"/g)];
  if (drawn.length !== 1) throw new Error(`${name}: ${message ?? "not a single path"}`);
  paths[name] = drawn[0][1];
}
const sorted = Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : 1));
await Bun.write(file, JSON.stringify(Object.fromEntries(sorted), null, 2) + "\n");
