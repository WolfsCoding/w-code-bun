// Browser-safe: Settings, the host and the agents share these types and checks.
import type { Provider } from "@w-code/agents";

type Transport<Value> =
  | { type: "stdio"; command: string; args: string[]; env: Value[] }
  | { type: "http"; url: string; headers: Value[] };
/** `secret` names an entry in the credential store. The value itself never leaves the host. */
export type McpValue = { name: string; value: string } | { name: string; secret: string };
/** What Settings sends. `set` holds a newly typed secret, and `secret` keeps the saved one. */
export type McpInputValue = McpValue | { name: string; set: string };

type Server<Value> = {
  name: string;
  /** The one project whose threads get the server. Without it every project does. */
  project?: string;
  transport: Transport<Value>;
  /** The client to sign in as, for a URL server that does not let W Code register its own. */
  client?: { id: string; issuer?: string; secret?: Value };
};
export type McpServer = Server<McpValue> & {
  id: string;
  enabled: boolean;
  /** The entries of the credential store that hold the sign-in, in order. */
  grant?: string[];
};
export type McpServerInput = Server<McpInputValue> & { id?: string };
/** A server from an agent's own settings. A `set` value was left out and has to be typed again. */
export type FoundServer = {
  agents: Provider[];
  server: McpServerInput;
  /** Settings of the agent that W Code has no counterpart for. */
  dropped: string[];
};
/** The name of the server W Code itself gives to every run. */
export const appServer = "w-code";
/** A server with its values filled in. It exists in the host only, for one turn. */
export type ReadyServer = {
  name: string;
  /** W Code's own server. The host asks the user where the thread's mode wants it, so the CLI does not. */
  app?: true;
  transport: Transport<{ name: string; value: string; sensitive: boolean }>;
};

export type McpState =
  | { state: "connected"; tools: string[] }
  | { state: "failed"; error: string }
  /** The CLI got the server and said nothing about it. */
  | { state: "unreported" };
export type McpReport = McpState & { name: string };
export type McpStatus = McpState & { provider: Provider; time: number };
export type McpServerEntry = Omit<McpServer, "grant"> & { signedIn: boolean; statuses: McpStatus[] };

export const valuesOf = <Value>(transport: Transport<Value>) =>
  transport.type === "stdio" ? transport.env : transport.headers;
export function withValues<From, To>(transport: Transport<From>, values: To[]): Transport<To> {
  return transport.type === "stdio" ? { ...transport, env: values } : { ...transport, headers: values };
}
/** A URL server without a token of its own can be signed in to. */
export const canSignIn = ({ transport }: Pick<McpServerInput, "transport">) =>
  transport.type === "http" &&
  !transport.headers.some(({ name }) => name.toLowerCase() === "authorization");
/** Whether a saved server already does what a found one would. */
export function covers(saved: McpServerInput, found: McpServerInput) {
  const target = ({ transport }: McpServerInput) =>
    transport.type === "stdio" ? JSON.stringify([transport.command, transport.args]) : transport.url;
  return (
    target(saved) === target(found) &&
    (saved.project === undefined || found.project === undefined || saved.project === found.project)
  );
}

/** The Windows credential store holds at most 2,560 bytes per entry. */
export const maxSecretBytes = 2500;
// Claude names a tool mcp__<server>__<tool>, so a double underscore would be ambiguous.
const serverName = /^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)*$/;
// Claude Code skips the first three, and Codex uses the last for its own connectors.
const reserved = new Set(["workspace", "claude-in-chrome", "computer-use", "codex_apps", appServer]);
const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const headerName = /^[A-Za-z0-9_-]+$/;
const control = /[\0-\x1f\x7f]/;

export type McpProblem = {
  field: "name" | "command" | "args" | "url" | "value" | "client" | "issuer" | "secret";
  /** The position of the variable or header the problem is in. */
  index?: number;
  message: string;
};

function valueProblem(value: McpInputValue) {
  if ("secret" in value) return;
  const text = "set" in value ? value.set : value.value;
  if ("set" in value && !text) return "Enter a value, or remove it.";
  if (control.test(text)) return "Use a value on one line.";
  if (new TextEncoder().encode(text).length > maxSecretBytes) return "This value is too long.";
}
/** The first thing that stops a save. `taken` holds the names of the other servers. */
export function serverProblem(
  { name, transport, client }: McpServerInput,
  taken: readonly string[],
): McpProblem | undefined {
  if (name.length > 48 || !serverName.test(name))
    return {
      field: "name",
      message: "Use lowercase letters and digits, with single - or _ between them.",
    };
  if (reserved.has(name))
    return { field: "name", message: "The agents use this name themselves. Pick another." };
  if (taken.includes(name)) return { field: "name", message: "Another server already has this name." };
  if (transport.type === "stdio") {
    if (!transport.command.trim())
      return { field: "command", message: "Enter the command that starts the server." };
    if (control.test(transport.command) || transport.command.length > 1000)
      return { field: "command", message: "Use a shorter command on one line." };
    if (transport.args.some((arg) => arg.includes("\0")) || transport.args.join("").length > 8000)
      return { field: "args", message: "Use shorter arguments." };
  } else {
    const url = URL.parse(transport.url);
    if (!url || !/^https?:$/.test(url.protocol) || control.test(transport.url) || url.href.length > 2000)
      return { field: "url", message: "Enter an http:// or https:// URL." };
    if (url.username || url.password)
      return { field: "url", message: "Put the credentials in a header instead." };
  }
  const problem = valuesProblem(valuesOf(transport), transport.type === "stdio");
  if (problem || !client) return problem;
  if (!client.id || control.test(client.id) || client.id.length > 500)
    return { field: "client", message: "Enter the ID of the client you registered." };
  const message = client.secret && valueProblem(client.secret);
  if (message) return { field: "secret", message };
  if (client.issuer !== undefined && !/^https?:$/.test(URL.parse(client.issuer)?.protocol ?? ""))
    return { field: "issuer", message: "Enter an https:// URL." };
}
/** The first thing wrong with environment variables, or with headers. */
export function valuesProblem(values: McpInputValue[], stdio: boolean) {
  const seen = new Set<string>();
  for (const [index, value] of values.entries()) {
    const problem = (message: string) => ({ field: "value" as const, index, message });
    if (value.name.length > 200 || !(stdio ? variableName : headerName).test(value.name))
      return problem(
        stdio ? "Use letters, digits and _ in the name." : "Use letters, digits, - and _ in the name.",
      );
    // Windows environment variables and HTTP headers ignore case.
    const key = value.name.toLowerCase();
    if (seen.has(key)) return problem("This name is already used above.");
    seen.add(key);
    const message = valueProblem(value);
    if (message) return problem(message);
  }
}

const isText = (value: unknown) => typeof value === "string";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export const isValue = (value: unknown) =>
  isRecord(value) &&
  isText(value.name) &&
  ["value", "secret", "set"].filter((key) => isText(value[key])).length === 1;
/** Whether a request has the shape of a server. `serverProblem` checks what it says. */
export function isServerInput(input: unknown): input is McpServerInput {
  if (!isRecord(input) || !isText(input.name) || !isRecord(input.transport)) return false;
  if (![input.id, input.project].every((value) => value === undefined || isText(value))) return false;
  const { client } = input;
  if (
    client !== undefined &&
    !(
      isRecord(client) &&
      isText(client.id) &&
      (client.issuer === undefined || isText(client.issuer)) &&
      (client.secret === undefined || isValue(client.secret))
    )
  )
    return false;
  const { type, command, args, env, url, headers } = input.transport;
  const values = type === "stdio" ? env : headers;
  if (!Array.isArray(values) || values.length > 50 || !values.every(isValue)) return false;
  return type === "stdio"
    ? isText(command) && Array.isArray(args) && args.every(isText)
    : type === "http" && isText(url);
}

export const appliesTo = ({ enabled, project }: McpServer, thread: string | undefined) =>
  enabled && (project === undefined || project === thread);

/** Fills in ${NAME} and ${NAME:-default} from the environment the app runs in. */
export function expandValue(text: string, env: Record<string, string | undefined>) {
  let missing: string | undefined;
  const value = text.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_, name: string, fallback?: string) => {
      const found = env[name] || fallback;
      if (found === undefined) missing ??= name;
      return found ?? "";
    },
  );
  return missing === undefined ? { value, expanded: value !== text } : { missing };
}

export type McpValueDraft = {
  key: string;
  name: string;
  value: string;
  sensitive: boolean;
  /** The saved secret this row keeps until something is typed. */
  saved?: string;
};
export type McpDraft = {
  id?: string;
  name: string;
  project?: string;
  type: "stdio" | "http";
  command: string;
  /** One argument per line, so an argument can hold spaces. */
  args: string;
  /** Kept exactly while the text above is unchanged. */
  savedArgs: string[];
  url: string;
  values: McpValueDraft[];
  /** The user's own client, while they chose to enter one. */
  client?: { id: string; issuer: string; secret: McpValueDraft };
};
export const newValue = (): McpValueDraft => ({
  key: crypto.randomUUID(),
  name: "",
  value: "",
  sensitive: true,
});
const valueDraft = (value: McpInputValue): McpValueDraft => ({
  ...newValue(),
  name: value.name,
  ...("secret" in value ? { saved: value.secret } : {}),
  ...("value" in value ? { value: value.value, sensitive: false } : {}),
});
export const newClient = (): NonNullable<McpDraft["client"]> => ({
  id: "",
  issuer: "",
  secret: { ...newValue(), name: "Client secret" },
});
export function draftOf(server?: McpServerInput): McpDraft {
  const client = server?.client;
  const transport = server?.transport;
  const stdio = transport?.type === "stdio" ? transport : undefined;
  return {
    id: server?.id,
    name: server?.name ?? "",
    project: server?.project,
    type: transport?.type ?? "stdio",
    command: stdio?.command ?? "",
    args: stdio?.args.join("\n") ?? "",
    savedArgs: stdio?.args ?? [],
    url: transport?.type === "http" ? transport.url : "",
    values: draftValues(transport ? valuesOf(transport) : []),
    ...(client
      ? {
          client: {
            id: client.id,
            issuer: client.issuer ?? "",
            secret: client.secret ? valueDraft(client.secret) : newClient().secret,
          },
        }
      : {}),
  };
}
export const draftValues = (values: readonly McpInputValue[]) => values.map(valueDraft);
function typed({ name, value, sensitive, saved }: McpValueDraft): McpInputValue {
  const named = { name: name.trim() };
  if (saved !== undefined && !value) return { ...named, secret: saved };
  return sensitive ? { ...named, set: value } : { ...named, value };
}
export const inputValues = (drafts: readonly McpValueDraft[]) => drafts.map(typed);
export function inputOf(draft: McpDraft): McpServerInput {
  const values = inputValues(draft.values);
  const { id, project } = draft;
  const client = draft.type === "http" ? draft.client : undefined;
  return {
    ...(client
      ? {
          client: {
            id: client.id.trim(),
            ...(client.issuer.trim() ? { issuer: client.issuer.trim() } : {}),
            // Many clients have no secret.
            ...(client.secret.value || client.secret.saved ? { secret: typed(client.secret) } : {}),
          },
        }
      : {}),
    ...(id === undefined ? {} : { id }),
    ...(project === undefined ? {} : { project }),
    name: draft.name.trim(),
    transport:
      draft.type === "stdio"
        ? {
            type: "stdio",
            command: draft.command.trim(),
            args:
              draft.args === draft.savedArgs.join("\n")
                ? draft.savedArgs
                : draft.args.split("\n").filter((arg) => arg.trim()),
            env: values,
          }
        : { type: "http", url: draft.url.trim(), headers: values },
  };
}
