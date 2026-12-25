import type { SecretStore } from "@w-code/connect/secrets";
import type { Fetch } from "../http";

/** Answers one server. `undefined` is an address it does not have. */
export type Fake = (request: Request, url: URL) => unknown | Promise<unknown>;
export type Sent = { origin: string; path: string; method: string; authorization: string };

/**
 * Stands in for the network. Each server takes one token and answers as its documentation says.
 * A request to any other server fails, and `sent` still lists it.
 */
export function fakeNetwork(servers: Record<string, { authorization: string; answer: Fake }>) {
  const sent: Sent[] = [];
  const request: Fetch = async (address, init) => {
    const message = new Request(address, init);
    const url = new URL(address);
    const authorization = message.headers.get("authorization") ?? "";
    sent.push({
      origin: url.origin,
      path: url.pathname + url.search,
      method: message.method,
      authorization,
    });
    const server = servers[url.origin];
    if (!server) throw Error("No such server: " + url.origin);
    if (authorization !== server.authorization)
      return Response.json({ message: "401 Unauthorized" }, { status: 401 });
    const answer = await server.answer(message, url);
    if (answer instanceof Response) return answer;
    return answer === undefined
      ? Response.json({ message: "404 Not Found" }, { status: 404 })
      : Response.json(answer);
  };
  return { request, sent };
}

export const basic = (user: string, token: string) => "Basic " + btoa(user + ":" + token);

export function memoryStore() {
  const saved = new Map<string, string>();
  const secrets = (key: string): SecretStore => ({
    get: async () => saved.get(key) ?? null,
    set: async (value) => void saved.set(key, value),
    delete: async () => void saved.delete(key),
  });
  return { saved, secrets };
}
