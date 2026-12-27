import { createApi, path, type Api, type Fetch } from "./http";
import { services, type ServiceId } from "./services";

export type Credentials = { site: string; email?: string; token: string };
/** What the service says about the token's owner. */
type Owner = {
  login: string;
  /** The id its filters take, where that is not the login. */
  user?: string;
  /** For a service whose address follows from the token. */
  site?: string;
};
type Connection = {
  api: (credentials: Credentials) => { base: string; headers: Record<string, string> };
  who: (api: Api) => Promise<Owner>;
};

const bearer = (token: string) => ({ authorization: "Bearer " + token });
const basic = (user: string, token: string) => ({
  authorization: "Basic " + Buffer.from(user + ":" + token).toString("base64"),
});

const connections: Record<ServiceId, Connection> = {
  gitlab: {
    api: ({ site, token }) => ({ base: site + "/api", headers: bearer(token) }),
    who: async (api) => ({ login: (await api.get<{ username: string }>("/v4/user")).username }),
  },
  bitbucket: {
    api: ({ email = "", token }) => ({
      base: "https://api.bitbucket.org/2.0",
      headers: email ? basic(email, token) : bearer(token),
    }),
    async who(api) {
      const user = await api.get<{ uuid: string; display_name?: string; nickname?: string }>("/user");
      return { login: user.nickname ?? user.display_name ?? user.uuid, user: user.uuid };
    },
  },
  bitbucketdc: {
    api: ({ site, token }) => ({ base: site + "/rest/api/latest", headers: bearer(token) }),
    async who(api) {
      const { headers } = await api.json("/projects", { query: { limit: 1 } });
      const login = headers.get("x-ausername");
      if (!login || login === "anonymous")
        throw Error("Bitbucket Data Center did not accept your token.");
      return { login };
    },
  },
  azure: {
    api: ({ site, token }) => ({ base: site, headers: basic("", token) }),
    async who(api) {
      type Identity = {
        id: string;
        providerDisplayName?: string;
        properties?: { Account?: { $value?: string } };
      };
      const { authenticatedUser: user } = await api.get<{ authenticatedUser?: Identity }>(
        "/_apis/connectionData",
      );
      const login = user?.properties?.Account?.$value ?? user?.providerDisplayName;
      // An organization with public projects answers a wrong token as this anonymous user.
      if (!user || !login || /^a{8}-/.test(user.id))
        throw Error("Azure DevOps did not accept your token.");
      return { login, user: user.id };
    },
  },
  forgejo: {
    api: ({ site, token }) => ({
      base: site + "/api/v1",
      headers: { authorization: "token " + token },
    }),
    who: async (api) => ({ login: (await api.get<{ login: string }>("/user")).login }),
  },
  gitcafe: {
    api: ({ token }) => ({ base: "https://git.cafe/api", headers: bearer(token) }),
    async who(api) {
      const { actorId, handle } = await api.get<{ actorId: string; handle: string }>("/auth/principal");
      return { login: handle, user: actorId };
    },
  },
  tanstack: {
    api: ({ token }) => ({ base: "https://source.tanstack.com/api/v1", headers: bearer(token) }),
    who: async (api) => ({ login: (await api.get<{ username: string }>("/user")).username }),
  },
  linear: {
    // A personal key goes without a scheme. Linear reads "Bearer" as an OAuth token.
    api: ({ token }) => ({ base: "https://api.linear.app", headers: { authorization: token } }),
    async who(api) {
      const { viewer, organization } = await linear<{
        viewer: { name: string; id?: string };
        organization: { urlKey: string };
      }>(api, "{ viewer { id name } organization { urlKey } }");
      return {
        login: viewer.name,
        user: viewer.id,
        site: "https://linear.app" + path`/${organization.urlKey}`,
      };
    },
  },
  jira: {
    api: ({ site, email = "", token }) => ({
      base: site + "/rest/api/3",
      headers: basic(email, token),
    }),
    async who(api) {
      const user = await api.get<{ accountId: string; displayName: string }>("/myself");
      return { login: user.displayName, user: user.accountId };
    },
  },
};

export async function linear<T>(api: Api, query: string, variables = {}): Promise<T> {
  type Answer = { data?: T; errors?: { message: string; extensions?: { code?: string } }[] };
  const { data, errors } = await api.post<Answer>("/graphql", { query, variables });
  const [error] = errors ?? [];
  if (error?.extensions?.code === "RATELIMITED")
    throw Error("Linear rate limit reached. Try again later.");
  if (error) throw Error("Linear rejected the request: " + error.message.slice(0, 300));
  if (!data) throw Error("Linear returned an unreadable response.");
  return data;
}

export function connect(service: ServiceId, credentials: Credentials, request?: Fetch): Api {
  const { base, headers } = connections[service].api(credentials);
  return createApi(services[service].name, base, headers, request);
}

/** Asks the service who a token belongs to, before anything is saved. */
export async function identify(service: ServiceId, credentials: Credentials, request?: Fetch) {
  const { login, ...owner } = await connections[service].who(connect(service, credentials, request));
  if (typeof login !== "string" || !login)
    throw Error(`${services[service].name} did not say who this token belongs to.`);
  return { login: login.slice(0, 200), ...owner };
}
