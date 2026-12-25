// Run by Bun for an agent that only starts MCP servers itself. Every line it gets goes to W Code's
// own server over HTTP, and the answers come back as lines. The address is read for each message,
// because the token in it changes with every turn. packages/agents/src/acpBridge.ts writes both files.
const [target] = process.argv.slice(2);
const waiting = new Map();
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");

async function relay(message) {
  const { id, method, params } = message;
  if (method === "notifications/cancelled") waiting.get(params?.requestId)?.abort();
  const gone = new AbortController();
  if (id !== undefined) waiting.set(id, gone);
  try {
    const { url, headers } = await Bun.file(target).json();
    const response = await fetch(url, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(message),
      signal: gone.signal,
      // A tool can wait for the user.
      timeout: false,
    });
    if (id === undefined) return;
    if (!response.ok) throw Error("W Code answered with status " + response.status + ".");
    if (!response.headers.get("content-type")?.startsWith("text/event-stream"))
      return send(await response.json());
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of response.body) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop();
      for (const line of lines) if (line.startsWith("data:")) send(JSON.parse(line.slice(5)));
    }
  } catch (error) {
    if (id !== undefined && !gone.signal.aborted)
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(error?.message ?? error) } });
  } finally {
    waiting.delete(id);
  }
}

for await (const line of console) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    continue;
  }
  void relay(message);
}
process.exit(0);
