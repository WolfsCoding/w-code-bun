// Account checks, catalog and GraphQL operations follow T3 Code's ExpoApi and SimlockDeviceHost.
import { homedir } from "node:os";
import { join } from "node:path";
import { gatewayOrigin, type SourceDraft, type SourceIdentity, type DevicePlatform } from ".";
import { specs } from "./toolchain";

export function machineGateway() {
  const url = process.env.AGENT_DEVICE_DAEMON_BASE_URL?.replace(/\/$/, "");
  const suffix = "/v1/agent-device";
  return url?.endsWith(suffix) && process.env.AGENT_DEVICE_DAEMON_AUTH_TOKEN
    ? gatewayOrigin(url.slice(0, -suffix.length))
    : undefined;
}
export function gateway(url: string, saved: string) {
  const origin = gatewayOrigin(url);
  if (!origin) throw Error("Invalid gateway URL.");
  const token =
    saved || (machineGateway() === origin ? process.env.AGENT_DEVICE_DAEMON_AUTH_TOKEN?.trim() : "");
  if (!token) throw Error("Add an agent token for this gateway in Settings.");
  return {
    token,
    baseUrl: origin + "/v1/agent-device",
    async request<T>(route: string, method = "GET"): Promise<T> {
      const response = await fetch(origin + "/v1/" + route, {
        method,
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: method === "POST" ? "{}" : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw Error("Simlock answered HTTP " + response.status + ".");
      return response.status === 204 ? ({} as T) : await response.json();
    },
  };
}
type App = { id: string; fullName: string };
type Viewer = {
  meActor?: {
    username?: string;
    firstName?: string;
    accounts: { appsPaginated: { edges: { node: App }[] } }[];
  };
};
type Session = {
  status: string;
  remoteConfig?: { agentDeviceRemoteSessionUrl: string; agentDeviceRemoteSessionToken: string };
};
export async function expo(saved: string) {
  const token = saved || process.env.EXPO_TOKEN?.trim();
  const login = token
    ? undefined
    : await Bun.file(join(homedir(), ".expo", "state.json"))
        .json()
        .catch(() => null);
  const secret = token || login?.auth?.sessionSecret;
  if (typeof secret !== "string" || !secret)
    throw Error("Sign in with eas login, set EXPO_TOKEN, or enter an Expo access token.");
  const headers: Record<string, string> = token
    ? { authorization: "Bearer " + token }
    : { "expo-session": secret };
  async function query<T>(query: string, variables = {}): Promise<T> {
    const response = await fetch("https://api.expo.dev/graphql", {
      method: "POST",
      body: JSON.stringify({ query, variables }),
      headers: { ...headers, "content-type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw Error("Expo answered HTTP " + response.status + ".");
    const result = await response.json();
    if (result.errors?.length || !result.data)
      throw Error(
        String(result.errors?.[0]?.message ?? "Expo could not process the request.")
          .replaceAll(secret, "[redacted]")
          .slice(0, 300),
      );
    return result.data;
  }
  return {
    async viewer(): Promise<SourceIdentity> {
      const { meActor } =
        await query<Viewer>(`query Viewer { meActor { ... on UserActor { username } ... on Robot { firstName }
        accounts { appsPaginated(first:100) { edges { node { id fullName } } } } } }`);
      if (!meActor) throw Error("No Expo account is signed in.");
      return {
        signedInAs: meActor.username || meActor.firstName || "Robot",
        via: saved ? "settings" : token ? "env" : "eas-login",
        apps: meActor.accounts.flatMap((a) =>
          a.appsPaginated.edges.map(({ node }) => ({ id: node.id, fullName: node.fullName })),
        ),
      };
    },
    async create(
      appId: string,
      platform: DevicePlatform,
      name: string,
      maxRunTimeMinutes: number,
      maxIdleTimeMinutes: number,
    ) {
      const data = await query<{ deviceRunSession: { createDeviceRunSession: { id: string } } }>(
        `mutation Create($input: CreateDeviceRunSessionInput!) {
        deviceRunSession { createDeviceRunSession(deviceRunSessionInput:$input){ id } } }`,
        {
          input: {
            appId,
            platform: platform.toUpperCase(),
            type: "AGENT_DEVICE",
            packageVersion: specs.agent.version,
            name,
            maxRunTimeMinutes,
            maxIdleTimeMinutes,
            corsOrigins: ["http://localhost"],
          },
        },
      );
      return data.deviceRunSession.createDeviceRunSession.id;
    },
    async session(id: string) {
      const data = await query<{ deviceRunSessions: { byId: Session } }>(
        `query Session($id: ID!) { deviceRunSessions { byId(deviceRunSessionId:$id) {
        status remoteConfig { ... on AgentDeviceRunSessionRemoteConfig {agentDeviceRemoteSessionUrl agentDeviceRemoteSessionToken} } } } }`,
        { id },
      );
      return data.deviceRunSessions.byId;
    },
    async stop(id: string) {
      await query(
        `mutation Stop($id: ID!) { deviceRunSession {ensureDeviceRunSessionStopped(deviceRunSessionId:$id){id status}} }`,
        { id },
      );
    },
    async active(appId: string) {
      const result = await query<{
        app: {
          byId: { deviceRunSessionsPaginated: { edges: { node: { name: string; id: string } }[] } };
        };
      }>(
        `query Active($appId:String!,$filter:DeviceRunSessionFilterInput){
        app{byId(appId:$appId){deviceRunSessionsPaginated(first:50,filter:$filter){edges{node{id name}}}}}}`,
        { appId, filter: { statuses: ["NEW", "QUEUED", "STARTING", "IN_PROGRESS"] } },
      );
      return result.app.byId.deviceRunSessionsPaginated.edges.map((e) => e.node);
    },
  };
}
export async function checkAccount(draft: SourceDraft, token: string): Promise<SourceIdentity> {
  if (draft.kind === "expo") return (await expo(token)).viewer();
  const identity = await gateway(draft.gatewayUrl, token).request<{ name: string; role: string }>(
    "identity",
  );
  if (!identity.name || identity.role !== "agent")
    throw Error("Use a Simlock token with the agent role.");
  return { signedInAs: identity.name, via: token ? "settings" : "env" };
}
