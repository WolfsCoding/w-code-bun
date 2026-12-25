/** Made-up model APIs on this computer: an OpenAI-compatible one at `openai` and one at `anthropic`. */
export function textApiServer({ key = "model-api-key" } = {}) {
  const seen: { path: string; headers: Headers; body?: any }[] = [];
  const answers = {
    subject: "Ignore case in project search.",
    title: "Case-insensitive search",
    body: "- Trim the query first",
    suggestion: "Add a test for tags",
  };
  let gate = Promise.resolve();
  let arrived = () => {};
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { pathname, searchParams } = new URL(request.url);
      const body: any = request.method === "POST" ? await request.json() : undefined;
      seen.push({ path: pathname, headers: request.headers, body });
      arrived();
      await gate;
      const anthropic = pathname.startsWith("/anthropic/v1");
      const given = anthropic
        ? request.headers.get("x-api-key")
        : request.headers.get("authorization")?.slice("Bearer ".length);
      const fail = (status: number, message: string) =>
        Response.json({ error: { message } }, { status });
      if (pathname === "/moved/v1/models") return Response.redirect("/v1/models");
      if (given !== key) return fail(401, `Incorrect API key provided: ${given}.`);
      if (pathname === "/anthropic/v1/models")
        return Response.json(
          searchParams.get("after_id")
            ? { data: [{ id: "claude-large" }], has_more: false, last_id: "claude-large" }
            : { data: [{ id: "claude-small" }], has_more: true, last_id: "claude-small" },
        );
      if (pathname === "/v1/models")
        return Response.json({
          data: ["maker/large", "maker/mini:free", "--flag"].map((id) => ({ id })),
        });
      if (/\/(chat\/completions|messages)$/.test(pathname)) {
        if (body.model === "gone") return fail(404, "The model does not exist.");
        const prompt: string = body.messages[0].content;
        const cut = body.model === "cut";
        const text = prompt.startsWith("Reply with OK")
          ? "OK"
          : "Here it is:\n```json\n" + JSON.stringify(answers) + "\n```";
        return Response.json(
          anthropic
            ? { content: [{ type: "text", text }], stop_reason: cut ? "max_tokens" : "end_turn" }
            : { choices: [{ message: { content: text }, finish_reason: cut ? "length" : "stop" }] },
        );
      }
      return new Response("Nothing here", { status: 404 });
    },
  });
  const origin = server.url.origin;
  return {
    key,
    seen,
    openai: origin + "/v1",
    anthropic: origin + "/anthropic/v1",
    moved: origin + "/moved/v1",
    /** Holds answers back until `release`. `asked` resolves with the next request. */
    hold() {
      const answer = Promise.withResolvers<void>();
      const request = Promise.withResolvers<void>();
      gate = answer.promise;
      arrived = request.resolve;
      return { asked: request.promise, release: answer.resolve };
    },
    stop: () => server.stop(true),
  };
}
