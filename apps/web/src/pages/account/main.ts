// Adapted from W Code WcAccount.tsx and desktopClerk.ts.
// Copyright (c) Microsoft Corporation. Licensed under the MIT License.
import { Clerk } from "@clerk/clerk-js";
import { loadClerkUIScript } from "@clerk/shared/loadClerkJsScript";
import type { UserProfileModalProps } from "@clerk/shared/types";
import type { ClerkRequest, ClerkResponse } from "@w-code/connect/clerk";
import { clerkAppearance } from "./clerkAppearance";
import { profilePages } from "./ProfilePages";

// This page runs Clerk's scripts on its own origin. It can reach Clerk through the host
// and report a profile. It holds no workbench capability and no account token.
const capability = location.hash.slice(1);
const entry = location.href;
const query = new URLSearchParams(location.search);
const profilePage = query.get("mode") === "profile";
const root = document.getElementById("account") as HTMLDivElement;
const notice = document.getElementById("notice")!;
const hint = document.getElementById("hint")!;
const browserFetch = window.fetch.bind(window);
if (profilePage) document.body.classList.add("manage");

for (const [name, value] of Object.entries(
  JSON.parse(query.get("theme") ?? "{}") as Record<string, string>,
)) {
  if (name === "scheme") document.documentElement.style.colorScheme = value;
  else if (/^[a-z]+$/.test(name)) document.documentElement.style.setProperty("--" + name, value);
}

async function ask<T>(method: string, value: unknown = null): Promise<T> {
  const res = await browserFetch("/api/" + method, {
    method: "POST",
    headers: { authorization: "Bearer " + capability, "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
  if (!res.ok) throw Error(await res.text());
  return res.json();
}
const tell = (message: object) => parent.postMessage({ type: "wc-account", ...message }, "*");
const close = document.createElement("button");
close.className = "close";
close.textContent = "Close";
close.onclick = () => tell({ close: true });
if (profilePage) root.append(close);

function fail(message: string) {
  notice.hidden = true;
  const retry = document.createElement("button");
  retry.className = "retry";
  retry.textContent = "Try Again";
  retry.onclick = () => {
    history.replaceState(null, "", entry);
    location.reload();
  };
  const text = document.createElement("p");
  text.setAttribute("role", "alert");
  text.append(message, retry);
  root.replaceChildren(text);
  if (profilePage) root.append(close);
}

// T3ConnectAccountPages opens Clerk's modal. Keep its own responsive layout, focus trap,
// close button and nested dialogs. Clerk has no onClose callback for UserProfile.
function openProfile(clerk: Clerk, sessionId: string) {
  const customPages = profilePages((page) => ask("listings", { sessionId, page }));
  const page = customPages.find(({ url }) => url === query.get("page"));
  const host = document.createElement("div");
  document.body.append(host);
  let opened = false;
  const observer = new MutationObserver(() => {
    if (host.querySelector(".dialog-backdrop")) {
      if (!opened) root.hidden = true;
      opened = true;
    } else if (opened) {
      observer.disconnect();
      tell({ close: true });
    }
  });
  observer.observe(host, { childList: true, subtree: true });
  const options = {
    getContainer: () => host,
    __experimental_startPath: page && "/" + page.url,
    customPages,
  } satisfies UserProfileModalProps;
  clerk.openUserProfile(options);
}

const failures: Record<string, string> = {
  provider_unavailable: "This sign-in method isn’t configured. Use your email address instead.",
  callback_unavailable:
    "W Connect couldn’t receive browser links. Windows sends w-code: links to another app. Use your email address instead.",
};

// GitHub, Google and Discord return through a w-code: link, which only some hosts can receive.
const emailOnly = {
  ready: "",
  taken:
    "Sign-in with GitHub, Google or Discord is unavailable because Windows sends w-code: links to another app on this computer. Use your email address.",
  none: "Sign-in with GitHub, Google or Discord isn’t available on this system. Use your email address.",
};

async function start() {
  const config = await ask<{ issuer: string; publishableKey: string; browser: keyof typeof emailOnly }>(
    "config",
  );
  const clerk = new Clerk(config.publishableKey);
  if (config.issuer !== "https://" + clerk.frontendApi) throw Error("Clerk issuer mismatch");

  // Clerk rejects a loopback Origin. Its SDK calls fetch with the URL from this hook,
  // and only those calls go through the host, which adds the native client token.
  const requests = new WeakSet<URL>();
  clerk.__internal_onBeforeRequest((request) => {
    if (request.url?.origin !== config.issuer) throw Error("Unexpected Clerk request origin");
    requests.add(request.url);
  });
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!(input instanceof URL) || !requests.has(input)) return browserFetch(input, init);
    const request = new Request(input, init);
    request.signal.throwIfAborted();
    let body: string | undefined;
    if (request.body) {
      let binary = "";
      for (const byte of new Uint8Array(await request.arrayBuffer()))
        binary += String.fromCharCode(byte);
      body = btoa(binary);
    }
    const result = await ask<ClerkResponse>("request", {
      url: request.url,
      method: request.method,
      contentType: request.headers.get("content-type"),
      body,
    } satisfies ClerkRequest);
    request.signal.throwIfAborted();
    return new Response(result.status === 204 ? null : result.body, result);
  }) as typeof fetch;

  await loadClerkUIScript({ publishableKey: config.publishableKey });
  const ClerkUI = (window as { __internal_ClerkUICtor?: never }).__internal_ClerkUICtor;
  if (!ClerkUI) throw Error("Clerk UI unavailable");

  // Clerk owns the hash while mounted. The frame capability is not a Clerk route.
  history.replaceState(null, "", location.pathname + location.search);
  const stay = () => {};
  await clerk.load({
    standardBrowser: false,
    ui: { ClerkUI },
    telemetry: false,
    // Clerk navigates after sign-in and sign-out. This page has a single view.
    routerPush: stay,
    routerReplace: stay,
    __internal_oauthTransport: {
      getRedirectUrl: () => ask<string>("redirect"),
      async open(url) {
        notice.hidden = true;
        try {
          return await ask<{ callbackUrl: string }>("open", url.href);
        } catch (error) {
          const reason = error instanceof Error ? error.message : "";
          notice.textContent =
            failures[reason] ?? "Browser sign-in didn’t finish. Try again or use your email address.";
          notice.hidden = false;
          throw error;
        }
      },
    },
    appearance: {
      ...clerkAppearance,
      elements: {
        ...clerkAppearance.elements,
        ...(config.browser === "ready"
          ? {}
          : { socialButtonsRoot: { display: "none" }, dividerRow: { display: "none" } }),
      },
    },
  });

  let shown: string | undefined;
  let reported: string | undefined;
  async function update() {
    const { session, user } = clerk;
    const email = user?.primaryEmailAddress?.emailAddress;
    const profile =
      session && user
        ? {
            sessionId: session.id,
            name: user.fullName || user.username || email || user.id,
            email,
            picture: user.imageUrl,
          }
        : null;
    const view = !profile ? "signIn" : profilePage ? "profile" : "done";
    if (view !== shown) {
      shown = view;
      hint.textContent = emailOnly[config.browser];
      hint.hidden = view !== "signIn" || !hint.textContent;
      if (view === "signIn") {
        const node = document.createElement("div");
        root.replaceChildren(node);
        clerk.mountSignIn(node, { routing: "hash", withSignUp: true });
      } else if (view === "profile" && profile) {
        openProfile(clerk, profile.sessionId);
      } else {
        const status = document.createElement("p");
        status.setAttribute("role", "status");
        status.textContent = "Signed in.";
        root.replaceChildren(status);
      }
    }
    const key = JSON.stringify(profile);
    if (key === reported) return;
    reported = key;
    await ask("profile", profile);
    tell({ signedIn: !!profile });
  }
  clerk.addListener(
    () => void update().catch(() => fail("Couldn’t save the W Connect session. Try again.")),
  );
  await update();
}

new ResizeObserver(() => tell({ height: document.body.offsetHeight })).observe(document.body);
window.addEventListener("keydown", (event) => {
  if (profilePage && root.hidden) return;
  if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) tell({ close: true });
});
start().catch(() => fail("Couldn’t load W Connect. Check your connection and try again."));
