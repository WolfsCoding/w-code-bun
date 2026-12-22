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
// The host names the project this window was opened on once, so keep it across reloads.
const info = await invoke("init");
const id = info.startProject ?? sessionStorage.getItem("project");
const project = info.projects.find((item) => item.id === id) ?? info.projects[0];
if (project) {
  sessionStorage.setItem("project", project.id);
  document.querySelector("h1").textContent = project.name;
  // Every workspace call names the folder it works in first.
  for (const entry of await invoke("list", project.root, "")) {
    const row = document.createElement("li");
    row.textContent = entry.name + (entry.directory ? "/" : "");
    document.querySelector("ul").append(row);
  }
}
document.querySelector("button").onclick = () => invoke("openBuiltin");
