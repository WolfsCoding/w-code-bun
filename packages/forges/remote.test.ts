import { expect, test } from "bun:test";
import { accountFor, parseRemote, serviceAt } from "./remote";
import { siteOf, type ForgeAccount, type ServiceId } from "./services";

const at = (remote: string) => {
  const found = parseRemote(remote);
  return found && found.host + " " + found.path;
};
const account = (service: ServiceId, site: string, sshHost?: string): ForgeAccount => ({
  id: site,
  service,
  site,
  sshHost,
  login: "sam",
});

test("reads the server and repository of every form Git takes", () => {
  for (const remote of [
    "https://gitlab.com/group/sub/app.git",
    "https://sam:secret@gitlab.com/group/sub/app/",
    "git@gitlab.com:group/sub/app.git",
    "ssh://git@gitlab.com:22/group/sub/app.git",
    "ssh://git@altssh.gitlab.com:443/group/sub/app.git",
    "  git@GitLab.com:/group/sub/app\n",
  ])
    expect(at(remote)).toBe("gitlab.com group/sub/app");
  expect(at("https://git.acme.com:8443/team/app.git")).toBe("git.acme.com:8443 team/app");
  expect(at("ssh://git@git.acme.com:2222/team/app.git")).toBe("git.acme.com team/app");
  expect(at("git@altssh.bitbucket.org:team/app.git")).toBe("bitbucket.org team/app");
  expect(at("https://source.tanstack.com/@sam/app.git")).toBe("source.tanstack.com sam/app");
  for (const remote of [
    "https://acme@dev.azure.com/acme/My%20Project/_git/app",
    "https://acme.visualstudio.com/DefaultCollection/My%20Project/_git/app",
    "git@ssh.dev.azure.com:v3/acme/My%20Project/app",
    "acme@vs-ssh.visualstudio.com:v3/acme/My%20Project/app",
  ])
    expect(at(remote)).toBe("dev.azure.com acme/My Project/app");
  expect(at("https://dev.azure.com/acme/_git/app")).toBe("dev.azure.com acme/app/app");
});

test("refuses what is no address of a repository", () => {
  for (const remote of [
    "",
    "C:/code/app",
    "C:\\code\\app",
    "../app",
    "/srv/app.git",
    "file:///srv/app.git",
    "ext::sh -c touch% /tmp/x",
    "https://gitlab.com/",
    "https://gitlab.com/group/%2e%2e%2fadmin",
    "https://gitlab.com/group/a%5cb",
    "git@gitlab.com:group/../../admin",
    "https://dev.azure.com/acme/app",
    "https://gitlab.com/%zz/app",
  ])
    expect(at(remote)).toBeNull();
});

test("finds an account by its exact address only", () => {
  const accounts = [
    account("gitlab", "https://gitlab.com"),
    account("gitlab", "https://git.acme.com:8443/code", "ssh.acme.com"),
    account("azure", "https://dev.azure.com/acme"),
  ];
  const found = (remote: string) => {
    const match = accountFor(parseRemote(remote)!, accounts);
    return match && match.account.site + " " + match.repository;
  };
  expect(found("https://gitlab.com/group/app")).toBe("https://gitlab.com group/app");
  expect(found("https://git.acme.com:8443/code/team/app")).toBe(
    "https://git.acme.com:8443/code team/app",
  );
  expect(found("ssh://git@git.acme.com:2222/team/app")).toBe("https://git.acme.com:8443/code team/app");
  expect(found("git@ssh.acme.com:team/app")).toBe("https://git.acme.com:8443/code team/app");
  expect(found("git@ssh.dev.azure.com:v3/acme/Shop/app")).toBe("https://dev.azure.com/acme Shop/app");
  for (const remote of [
    // Names that only look like a signed-in address.
    "https://gitlab.com.evil.example/group/app",
    "https://gitlab.com@evil.example/group/app",
    "https://gitlab.com%2f@evil.example/group/app",
    "https://evil.example/gitlab.com/group/app",
    "git@evil.example:gitlab.com/group/app",
    "https://evil-gitlab.com/group/app",
    "https://gitlab.com:8443/group/app",
    "https://git.acme.com/code/team/app",
    "https://git.acme.com:8443/other/team/app",
    "https://git.acme.com:8443/codeteam/app",
    "https://ssh.acme.com/team/app",
    "https://dev.azure.com/other/Shop/_git/app",
  ])
    expect(found(remote)).toBeUndefined();
});

test("names the likely service of an unknown server", () => {
  expect(serviceAt("gitlab.acme.com")).toBe("gitlab");
  expect(serviceAt("code.forgejo.acme.com:3000")).toBe("forgejo");
  expect(serviceAt("codeberg.org")).toBe("forgejo");
  expect(serviceAt("dev.azure.com")).toBe("azure");
  expect(serviceAt("git.acme.com")).toBeUndefined();
  expect(serviceAt("notgitlab.com")).toBeUndefined();
});

test("binds a sign-in to one protected address", () => {
  expect(siteOf("gitlab", " git.acme.com/code/ ")).toBe("https://git.acme.com/code");
  expect(siteOf("gitlab", "http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
  expect(siteOf("jira", "acme")).toBe("https://acme.atlassian.net");
  expect(siteOf("jira", "https://acme.atlassian.net/jira/projects?x")).toBe(
    "https://acme.atlassian.net",
  );
  expect(siteOf("azure", "Acme")).toBe("https://dev.azure.com/acme");
  expect(siteOf("azure", "https://acme.visualstudio.com")).toBe("https://dev.azure.com/acme");
  expect(siteOf("bitbucket", "https://evil.example")).toBe("https://bitbucket.org");
  expect(() => siteOf("gitlab", "http://git.acme.com")).toThrow("https");
  for (const address of ["", "https://sam:pw@git.acme.com", "ftp://git.acme.com", "https://"])
    expect(() => siteOf("gitlab", address)).toThrow();
  expect(() => siteOf("azure", "https://dev.azure.com.evil.example/acme")).toThrow();
});
