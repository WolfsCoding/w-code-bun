// Fake codex/claude: echoes argv + stdin as provider-shaped JSONL. Mode is the second argv.
const [provider, mode, ...args] = process.argv.slice(2);
const prompt = await new Response(Bun.stdin.stream()).text();
const out = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

if (mode === "hang") {
  out(
    provider === "codex"
      ? { type: "thread.started", thread_id: "t-hang" }
      : { type: "system", subtype: "init", session_id: "s-hang" },
  );
  await new Promise(() => setInterval(() => {}, 1000));
}
if (mode === "crash") {
  process.stderr.write("boom\n");
  process.exit(3);
}

const echo = `args=${args.join(" ")}|prompt=${prompt}`;
if (provider === "codex") {
  out({ type: "thread.started", thread_id: "thread-1" });
  out({ type: "turn.started" });
  process.stdout.write("not json noise\n");
  out({ type: "item.completed", item: { type: "agent_message", text: echo } });
  if (mode === "fail") out({ type: "turn.failed", error: { message: "rate limited" } });
  else out({ type: "turn.completed", usage: {} });
} else {
  out({ type: "system", subtype: "init", session_id: "sess-1" });
  // Split one event across two writes to exercise line buffering.
  const line = JSON.stringify({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text: echo } },
  });
  process.stdout.write(line.slice(0, 10));
  await Bun.sleep(5);
  process.stdout.write(`${line.slice(10)}\n`);
  out(
    mode === "fail"
      ? { type: "result", subtype: "error_during_execution", is_error: true, result: "denied" }
      : { type: "result", subtype: "success", is_error: false, result: echo, session_id: "sess-1" },
  );
}
