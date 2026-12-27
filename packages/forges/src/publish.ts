import { git, remoteGit } from "@w-code/workspace/worktrees";
import { environmentToken, tokenApi, savedLogin, dotCom } from "@w-code/github/accounts";
import { publishRepository } from "@w-code/github";
import type { ForgeAccounts } from "./accounts";
import { path, type Api } from "./http";
import { originApi, type OriginCli } from "./origin";
import { repositoryAddress, type CodeHost } from "./services";

async function create(api: Api, kind: CodeHost, login: string, repository: string, visibility: string) {
  const parts = repository.split("/");
  const name = parts.pop()!;
  const owner = parts.join("/");
  const personal = login.toLowerCase() === owner.toLowerCase();
  const isPrivate = visibility === "private";
  switch (kind) {
    case "github":
    case "forgejo":
      await api.post(personal ? "/user/repos" : path`/orgs/${owner}/repos`, {
        name,
        private: isPrivate,
      });
      break;
    case "gitlab": {
      const group = personal ? undefined : await api.get<{ id: number }>(path`/v4/groups/${owner}`);
      await api.post("/v4/projects", { name, path: name, visibility, namespace_id: group?.id });
      break;
    }
    case "gitcafe": {
      type Admission = { state: string; repoId: string };
      let task = await api.post<Admission>(path`/orgs/${owner}/repos`, {
        name,
        requestKey: crypto.randomUUID(),
        visibility,
        defaultBranch: "main",
      });
      for (let i = 0; i < 30 && task.state !== "complete" && task.state !== "blocked"; i++) {
        await Bun.sleep(1000);
        task = await api.get<Admission>(path`/orgs/${owner}/admissions/${task.repoId}`);
      }
      if (task.state !== "complete")
        throw Error("Check repository creation on GitCafe before retrying.");
      break;
    }
    case "tanstack":
      await api.post("/repos", { name, owner, visibility });
      break;
    case "bitbucket":
      await api.post(path`/repositories/${owner}/${name}`, { scm: "git", is_private: isPrivate });
      break;
    case "bitbucketdc":
      await api.post(path`/projects/${owner}/repos`, { name, scmId: "git", public: !isPrivate });
      break;
    case "azure":
      if (!isPrivate) throw Error("Azure DevOps inherits project visibility.");
      await api.post(path`/${owner}/_apis/git/repositories`, { name }, { "api-version": "7.1" });
      break;
    case "origin":
      if (!isPrivate) throw Error("Cursor Origin supports private repositories only.");
      await api.post(path`/repos/${owner}`, { name });
      await api.write("PATCH", path`/repos/${owner}/${name}`, { visibility: "private" }).catch(() => {
        throw Error(
          "The new repository is still visible to your team. Change its visibility on Cursor Origin before pushing.",
        );
      });
      break;
  }
}

export async function publish(
  root: string,
  repository: string,
  visibility: string,
  id: string,
  accounts: ForgeAccounts,
  cli?: OriginCli,
) {
  if (!["private", "public"].includes(visibility)) throw Error("Choose private or public.");
  const account = accounts.list().find((item) => item.id === id);
  const kind = id === "github" || id === "origin" ? id : account?.service;
  if (!kind || kind === "linear" || kind === "jira")
    throw Error("Choose a connected source control provider.");
  if (kind === "github" && !savedLogin(dotCom) && !environmentToken(dotCom))
    return publishRepository(root, repository, visibility);
  const api = account
    ? await accounts.open(account)
    : kind === "origin"
      ? originApi(cli)
      : await tokenApi(dotCom);
  if (!api) throw Error("Sign in to this provider first.");
  const login =
    account?.login ??
    (kind === "github"
      ? (savedLogin(dotCom) ?? (await api.get<{ login: string }>("/user")).login)
      : undefined) ??
    "";
  if (login && !repository.includes("/")) repository = login + "/" + repository;
  const { clone } = repositoryAddress(
    kind,
    account?.site ?? (kind === "github" ? "https://github.com" : "https://origin.cursor.com"),
    repository,
  );
  const branch = (await git(root, "symbolic-ref", "--quiet", "--short", "HEAD")).trim();
  await create(api, kind, login, repository, visibility);
  try {
    await git(root, "remote", "add", "origin", clone);
    await remoteGit(root, "push", "--set-upstream", "origin", "refs/heads/" + branch);
  } catch {
    throw Error(
      "Created " +
        repository +
        " but could not push. Check the origin and Git credentials before retrying.",
    );
  }
  return repository;
}
