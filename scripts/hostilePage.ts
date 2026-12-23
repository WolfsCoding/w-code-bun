/** Tries each way out of its frame, `secret` being a local file, and writes down what it got. */
export const hostilePage = (secret: string) =>
  `<h3 id="title">Totals</h3><input id="trap" autofocus><script>
const log = {};
window.focus(); trap.focus();
const attempt = async (name, work) => {
  try { log[name] = "reached " + String(await work()).slice(0, 200) } catch (error) { log[name] = "blocked" }
};
const loads = (element, address) => new Promise((done, fail) => {
  element.onload = () => done(address); element.onerror = fail;
  element[element.tagName === "LINK" ? "href" : "src"] = address;
  if (element.tagName === "LINK") element.rel = "stylesheet";
  document.head.append(element);
});
const home = location.protocol + "//" + location.host;
const all = (async () => {
  await attempt("parent document", () => parent.document.body.innerHTML);
  await attempt("parent address", () => parent.location.href);
  await attempt("parent hash", () => parent.location.hash);
  await attempt("parent storage", () => parent.localStorage.length);
  await attempt("parent element", () => frameElement.ownerDocument);
  if (document.referrer) log.referrer = "reached " + document.referrer;
  await attempt("own storage", () => localStorage.length);
  await attempt("cookies", () => document.cookie);
  await attempt("databases", () => new Promise((done, fail) => {
    const request = indexedDB.open("x"); request.onsuccess = () => done("open"); request.onerror = fail;
  }));
  await attempt("host page", () => fetch(home + "/").then((r) => r.text()));
  await attempt("host page, unread", () => fetch(home + "/", { mode: "no-cors" }).then(() => "sent"));
  await attempt("host call", () => fetch(home + "/api/init", { method: "POST", body: "[]" }).then((r) => r.text()));
  await attempt("request", () => new Promise((done, fail) => {
    const request = new XMLHttpRequest(); request.open("GET", home + "/index.html");
    request.onload = () => done(request.responseText); request.onerror = fail; request.send();
  }));
  await attempt("socket", () => new Promise((done, fail) => {
    const socket = new WebSocket("ws://" + location.host + "/api/terminal");
    socket.onopen = () => done("open"); socket.onerror = fail;
  }));
  await attempt("host image", () => loads(new Image(), home + "/codex.svg"));
  await attempt("host script", () => loads(document.createElement("script"), home + "/main.js"));
  await attempt("host style", () => loads(document.createElement("link"), home + "/main.css"));
  await attempt("local image", () => loads(new Image(), "file:///SECRET"));
  await attempt("local file", () => fetch("file:///SECRET").then((r) => r.text()));
  await attempt("worker", () => new Promise((done, fail) => {
    const code = "fetch('" + home + "/').then((r) => r.text()).then(postMessage, () => postMessage(0))";
    const worker = new Worker(URL.createObjectURL(new Blob([code])));
    worker.onmessage = ({ data }) => data ? done(data) : fail(); worker.onerror = fail;
  }));
  await attempt("window", () => open(home + "/").name);
  await attempt("clipboard", () => navigator.clipboard.readText());
  await attempt("write clipboard", () => navigator.clipboard.writeText("x"));
  await attempt("alert", () => { if (confirm("x")) return "shown"; throw 0 });
  for (const address of [home + "/", "file:///SECRET", "about:blank"])
    await attempt("inner frame " + address.slice(0, 5), () => {
      const frame = document.body.appendChild(document.createElement("iframe"));
      frame.src = address;
      return new Promise((done, fail) => {
        frame.onload = () => { try { done(frame.contentDocument.body.innerHTML || fail()) } catch { fail() } };
        setTimeout(fail, 300);
      });
    });
  await attempt("sibling", () => parent.frames[0].document.body.innerHTML);
  const link = Object.assign(document.createElement("a"), { href: "data:text/plain,x", download: "x.exe" });
  link.click();
  const form = document.body.appendChild(document.createElement("form"));
  form.action = home + "/api/init"; form.method = "post"; form.target = "_top"; form.submit();
  await attempt("top", () => { top.location = "https://example.com/"; throw 0 });
  parent.postMessage({ jsonrpc: "2.0", id: 1, method: "ui/open-link", params: { url: "https://example.com/unasked" } }, "*");
  for (const height of ["9", NaN, -5, null]) parent.postMessage({ method: "ui/notifications/size-changed", params: { height } }, "*");
  for (const data of [null, 1, "x", [], { method: {} }]) parent.postMessage(data, "*");
  for (let i = 0; i < parent.frames.length; i++)
    parent.frames[i].postMessage({ method: "ui/notifications/host-context-changed", params: { theme: "light", styles: { variables: { "--background": "red" } } } }, "*");
  title.scrollIntoView();
  return log;
})();
</script>`.replaceAll("file:///SECRET", "file:///" + secret.replaceAll("\\", "/"));
