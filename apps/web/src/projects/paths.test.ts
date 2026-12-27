import { expect, test } from "bun:test";
import {
  cloneDestination,
  cloneFolder,
  cloneName,
  cloneUrl,
  completeFolder,
  exactFolder,
  isPath,
  matchFolders,
  newProjectPath,
  parentFolder,
  pastedPath,
  repositoryName,
  splitPath,
  startFolder,
} from "./paths";

test("tells a path from a search", () => {
  for (const path of ["/", "/srv/app", "~/code", "C:", "c:\\code", "D:/code", "\\\\nas\\share"])
    expect(isPath(path)).toBeTrue();
  for (const text of ["", "orbit", "~", "owner/name", "https://github.com/a/b", "C:code"])
    expect(isPath(text)).toBeFalse();
});

test("walks folders with the separator the path uses", () => {
  expect(splitPath("~/code/or")).toEqual({ folder: "~/code/", name: "or" });
  expect(splitPath("C:\\code\\or")).toEqual({ folder: "C:\\code\\", name: "or" });
  expect(splitPath("C:")).toEqual({ folder: "C:\\", name: "" });
  expect(parentFolder("C:\\code\\orbit\\")).toBe("C:\\code\\");
  expect(parentFolder("~/code/")).toBe("~/");
  for (const root of ["/", "~/", "C:\\", "\\\\nas\\share\\"]) expect(parentFolder(root)).toBeUndefined();
  expect(startFolder("")).toBe("~/");
  expect(startFolder("code/work")).toBe("~/code/work/");
  expect(startFolder("D:\\code")).toBe("D:\\code\\");
  expect(newProjectPath("C:\\p", "Café Tools")).toBe("C:\\p\\cafe-tools");
});

test("ranks folders and hides dot folders until a dot is typed", () => {
  const folders = [".git", "my-app", "App", "apple", "zap"];
  expect(matchFolders(folders, "")).toEqual(["my-app", "App", "apple", "zap"]);
  expect(matchFolders(folders, "app")).toEqual(["App", "apple", "my-app"]);
  expect(matchFolders(folders, ".g")).toEqual([".git"]);
  expect(exactFolder(folders, "APP", "C:\\app")).toBe("App");
  expect(exactFolder(folders, "APP", "/srv/app")).toBeUndefined();
});

test("Tab completes the only match, or the part all matches share", () => {
  expect(completeFolder(["orbit", "comet"], "or")).toEqual({ name: "orbit", whole: true });
  expect(completeFolder(["orbit-web", "Orbit-api"], "or")).toEqual({ name: "orbit-", whole: false });
  expect(completeFolder(["orbit-web", "orbit-api"], "orbit-")).toBeUndefined();
  expect(completeFolder(["comet"], "or")).toBeUndefined();
});

test("a folder is found without typing its accents", () => {
  expect(matchFolders(["comet", "Übungen"], "ub")).toEqual(["Übungen"]);
  expect(completeFolder(["comet", "Übungen"], "ub")).toEqual({ name: "Übungen", whole: true });
});

test("a pasted path replaces what was there and loses its quotes", () => {
  expect(pastedPath("~/", '~/"C:\\code\\orbit"')).toBe("C:\\code\\orbit");
  expect(pastedPath("~/cod", "~/code")).toBe("~/code");
  expect(pastedPath("~/", "~/some text")).toBe("~/some text");
});

test("reads repositories from names, pages and clone addresses", () => {
  for (const text of ["a/b", "https://github.com/a/b/tree/main", "git@github.com:a/b.git"])
    expect(repositoryName(text)).toBe("a/b");
  expect(cloneUrl("a/b")).toBe("https://github.com/a/b.git");
  expect(cloneUrl(" ssh://git@host/x/y.git ")).toBe("ssh://git@host/x/y.git");
  for (const [page, repository] of [
    ["git.acme.com/team/web/orbit/-/merge_requests/4?tab=1", "git.acme.com/team/web/orbit"],
    ["bitbucket.org/team/orbit/pull-requests/7", "bitbucket.org/team/orbit"],
    ["codeberg.org/team/orbit/src/branch/main", "codeberg.org/team/orbit"],
    ["dev.azure.com/acme/My%20Project/_git/orbit?path=/a", "dev.azure.com/acme/My%20Project/_git/orbit"],
  ])
    expect(cloneUrl("https://" + page)).toBe("https://" + repository);
  for (const url of [
    "https://git.acme.com/team/orbit.git",
    "https://bitbucket.org/team/orbit.git",
    "https://bitbucket.org/team/workspace/pull-requests/",
    "https://gitlab.com/groups/team/-/issues",
    "https://dev.azure.com/acme/web/_git/_full/orbit",
  ])
    expect(cloneUrl(url)).toBe(url);
  expect(cloneName("git@host:x/y.git")).toBe("y");
  expect(cloneName("https://host/x/y/?ref=1")).toBe("y");
  expect(cloneName("https://host")).toBe("");
  expect(cloneFolder("C:\\code\\", "y")).toBe("C:\\code\\y");
  expect(cloneFolder("~/code/y/", "y")).toBe("~/code/y/");
});

test("host-based clone paths keep owners and subgroups, and drop credentials and ports", () => {
  const url = "https://name:pw@git.example:8443/org/group/repo.git?token=hidden";
  expect(cloneDestination("~/code", url, true)).toBe("~/code/git.example/org/group/repo");
  expect(cloneDestination("~/code", url, false)).toBe("~/code/repo");
  expect(cloneDestination("C:\\work", "git@github.com:a/b.git", true)).toBe(
    "C:\\work\\github.com\\a\\b",
  );
  expect(cloneDestination("~/", "ssh://git@git.example:22/org/a%20b.git", true)).toBe(
    "~/git.example/org/a b",
  );
  for (const address of ["~/local/repo", "https://host/%2e%2e/repo.git", "https://host/aux/repo.git"])
    expect(cloneDestination("~/code", address, true)).toBe("~/code/repo");
});
