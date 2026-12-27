// A single peer with independent threads. The test controls completion via steer.
const labels = new Map<string, string>();
let initialized = false;
let next = 0;
const send = (frame: object) => console.log(JSON.stringify(frame));
for await (const line of console) {
  const { id, method, params, result } = JSON.parse(line);
  if (!method) {
    if (result?.decision !== "accept") process.exit(3);
    const threadId = id.slice(4);
    send({
      method: "item/agentMessage/delta",
      params: { threadId, itemId: "message", delta: labels.get(threadId) + "!" },
    });
    continue;
  }
  if (id === undefined) continue;
  const reply = (result: object) => send({ id, result });
  const threadId = params.threadId;
  const turn = { id: "turn", status: "completed" };
  switch (method) {
    case "initialize":
      if (initialized) process.exit(4);
      initialized = true;
      reply({});
      break;
    case "thread/resume":
    case "thread/start": {
      const session = threadId ?? process.pid + "-" + ++next;
      const token = params.config["mcp_servers.w-code"].http_headers.Authorization;
      if (process.argv.join(" ").includes(token) || Object.values(process.env).includes(token))
        process.exit(5);
      labels.set(session, token.slice("Bearer ".length).split("-")[0]);
      reply({ thread: { id: session } });
      break;
    }
    case "turn/start":
      reply({ turn });
      send({ method: "turn/started", params: { threadId, turn } });
      send({
        method: "item/commandExecution/requestApproval",
        id: "ask-" + threadId,
        params: { threadId, itemId: "cmd", command: "echo " + labels.get(threadId) },
      });
      break;
    case "turn/steer": {
      if (params.input[0].text === "crash") process.exit(6);
      const child = "sub-" + threadId;
      send({ method: "thread/started", params: { thread: { id: child, parentThreadId: threadId } } });
      send({
        method: "item/completed",
        params: {
          threadId: child,
          item: { type: "agentMessage", text: "child " + labels.get(threadId) },
        },
      });
      send({ method: "turn/completed", params: { threadId: child, turn } });
      reply({});
      send({ method: "turn/completed", params: { threadId, turn } });
      break;
    }
    case "thread/unsubscribe":
      reply({ status: "unsubscribed" });
      send({ method: "thread/closed", params: { threadId } });
      break;
    default:
      reply({});
  }
}
export {};
