const token = location.hash.slice(1) || sessionStorage.getItem("session");
if (!token) throw Error("Open this folder through W Code Bun settings");
sessionStorage.setItem("session", token);
history.replaceState(null, "", "/");
async function invoke(method, ...args) {
  const response = await fetch("/api/" + method, {
    method: "POST",
    headers: { authorization: "Bearer " + token },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw Error((await response.text()) || "Workspace unavailable");
  return response.json();
}
document.querySelector("h1").textContent = (await invoke("init")).name;
for (const entry of await invoke("list", "")) {
  const row = document.createElement("li");
  row.textContent = entry.name + (entry.directory ? "/" : "");
  document.querySelector("ul").append(row);
}
document.querySelector("button").onclick = () => invoke("open", "builtin");
