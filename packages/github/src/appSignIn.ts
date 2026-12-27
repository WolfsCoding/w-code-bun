import type { SecretStore } from "@w-code/connect/secrets";
import { createApi, type Fetch } from "@w-code/forges/http";

export const appId = () => process.env.W_CODE_GITHUB_APP_CLIENT_ID?.trim();
type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  interval?: number;
};
export type Session = { access: string; refresh?: string; expires?: number };
type Pending = {
  id: string;
  code: string;
  expires: number;
  next: number;
  interval: number;
  polling: boolean;
};

function session(response: TokenResponse): Session {
  if (!response.access_token) throw Error("Sign in with GitHub again.");
  return {
    access: response.access_token,
    refresh: response.refresh_token,
    expires: response.expires_in ? Date.now() + response.expires_in * 1000 : undefined,
  };
}
function post<T>(path: string, fields: Record<string, string>, request?: Fetch) {
  const client_id = appId();
  if (!client_id) throw Error("GitHub App sign-in is unavailable.");
  return createApi("GitHub", "https://github.com", {}, request).post<T>(path, { client_id, ...fields });
}

// Only the short user code goes to the browser. The device code remains on the host.
export function appSignIn(request?: Fetch, now = Date.now) {
  let active: Pending | undefined;
  return {
    async start() {
      const result = await post<{
        device_code: string;
        user_code: string;
        expires_in: number;
        interval?: number;
      }>("/login/device/code", {}, request);
      if (!result.device_code || !result.user_code || !(result.expires_in > 0))
        throw Error("GitHub did not return a sign-in code.");
      const interval = Math.max(1, result.interval ?? 5) * 1000;
      active = {
        id: crypto.randomUUID(),
        code: result.device_code,
        expires: now() + result.expires_in * 1000,
        next: now() + interval,
        interval,
        polling: false,
      };
      return { id: active.id, code: result.user_code, interval };
    },
    cancel(id: string) {
      if (active?.id === id) active = undefined;
    },
    async poll(id: string) {
      const current = active;
      if (!current || current.id !== id || now() >= current.expires)
        throw Error("The sign-in code expired. Start again.");
      if (now() < current.next || current.polling) return { interval: current.interval };
      current.polling = true;
      try {
        const result = await post<TokenResponse>(
          "/login/oauth/access_token",
          { device_code: current.code, grant_type: "urn:ietf:params:oauth:grant-type:device_code" },
          request,
        );
        if (active !== current) throw Error("Sign-in cancelled.");
        if (result.error === "slow_down")
          current.interval = Math.max(current.interval + 5000, (result.interval ?? 0) * 1000);
        if (result.error === "slow_down" || result.error === "authorization_pending")
          return { interval: current.interval };
        active = undefined;
        if (result.error === "access_denied") throw Error("GitHub sign-in was declined.");
        return { session: session(result) };
      } finally {
        current.polling = false;
        current.next = now() + current.interval;
      }
    },
  };
}

const refreshing = new Map<string, Promise<string>>();
export function accessToken(key: string, secret: SecretStore, request?: Fetch) {
  const pending = refreshing.get(key);
  if (pending) return pending;
  const work = (async () => {
    const stored = await secret.get();
    if (!stored) throw Error("Sign in with GitHub again.");
    const item: Session = JSON.parse(stored);
    if (!item.expires || Date.now() + 60000 < item.expires) return item.access;
    if (!item.refresh) throw Error("Sign in with GitHub again.");
    const result = await post<TokenResponse>(
      "/login/oauth/access_token",
      { grant_type: "refresh_token", refresh_token: item.refresh },
      request,
    );
    const next = session(result);
    if ((await secret.get()) !== stored) throw Error("The GitHub sign-in changed.");
    await secret.set(JSON.stringify(next));
    return next.access;
  })().finally(() => refreshing.delete(key));
  refreshing.set(key, work);
  return work;
}
