import type { HostDescriptor, PairReply } from "@w-code/remote/types";

const at = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const code = at<HTMLInputElement>("code");
const name = at<HTMLInputElement>("name");
const error = at("error");
const button = document.querySelector("button")!;

function deviceName() {
  const agent = navigator.userAgent;
  const system = /iPhone|iPad|Android|Windows|Mac|Linux/.exec(agent)?.[0].replace("Mac", "macOS");
  const browser = /Edg|Firefox|Chrome|Safari/.exec(agent)?.[0].replace("Edg", "Edge");
  return [browser, system].filter(Boolean).join(" on ") || "Browser";
}
code.value = decodeURIComponent(location.hash.slice(1)).slice(0, 20);
history.replaceState(null, "", location.pathname);
name.value = deviceName();
(code.value ? button : code).focus();
void fetch("/.well-known/w-code-bun")
  .then((response) => response.json())
  .then(
    ({ label }: HostDescriptor) => (document.querySelector("h1")!.textContent = "Pair with " + label),
  )
  .catch(() => {});

document.querySelector("form")!.addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  button.textContent = "Pairing…";
  const waiting = setTimeout(() => {
    button.textContent = "Waiting for approval in Sharing & access…";
  }, 1500);
  error.hidden = true;
  try {
    const response = await fetch("/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: code.value, name: name.value, kind: "browser" }),
    });
    if (!response.ok) throw Error((await response.text()) || "This address refused the request.");
    const { token } = (await response.json()) as PairReply;
    sessionStorage.removeItem("session");
    localStorage.setItem("device", token);
    location.replace("/");
  } catch (reason) {
    error.textContent =
      reason instanceof TypeError
        ? "Could not reach that computer. Try again."
        : (reason as Error).message;
    error.hidden = false;
    button.disabled = false;
    button.textContent = "Pair";
  } finally {
    clearTimeout(waiting);
  }
});
