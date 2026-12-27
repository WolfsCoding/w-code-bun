const fs = require("node:fs");
const {
  assertCommitOnDefaultBranch,
  assertNightlyOrder,
  assertReleaseSource,
  shouldReleaseNightly,
  resolveLatestNightlyCommit,
} = require("./check-nightly-release.cjs");
const { prereleaseVersion, previousReleaseTag, stableVersion } = require("./release-version.cjs");

// The same preflight as T3 Code, with the latest published stable version as the
// baseline so promoting a nightly does not require a separate package.json bump.
async function planRelease({ github, context, core, env = process.env, date = new Date() }) {
  const dispatch = context.eventName === "workflow_dispatch";
  const channel =
    context.eventName === "schedule"
      ? "nightly"
      : dispatch
        ? env.DISPATCH_CHANNEL || "preview"
        : "stable";
  await assertReleaseSource({ github, context, releaseChannel: channel });
  if (context.eventName === "schedule" && !(await shouldReleaseNightly({ github, context, core })))
    return;
  const tags = await github.paginate(
    github.rest.repos.listReleases,
    { ...context.repo, per_page: 100 },
    (response) => response.data.filter((r) => !r.draft).map((r) => r.tag_name),
  );
  const stable = tags.filter((t) => /^v\d+\.\d+\.\d+$/.test(t));
  const latest = stable.sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
  let ref = context.sha;
  let release;
  if (channel === "stable") {
    let version = context.ref.replace("refs/tags/", "");
    if (dispatch) {
      const nightly = await resolveLatestNightlyCommit({ github, context, core });
      await assertCommitOnDefaultBranch({ github, context, sha: nightly.sha });
      ref = nightly.sha;
      version = env.DISPATCH_VERSION || nightly.version;
    }
    release = stableVersion(version);
    if (release.is_prerelease) throw Error("Stable releases need an x.y.z tag.");
    if (latest && previousReleaseTag({ channel, tag: latest, tags: [release.tag] }))
      throw Error("A newer Stable version has already shipped.");
  } else {
    release = prereleaseVersion({
      channel,
      desktopVersion: latest ? latest.slice(1) : require("../../package.json").version,
      date,
      runNumber: context.runNumber,
      sha: ref,
    });
    if (channel === "nightly") await assertNightlyOrder({ github, context, tag: release.tag });
  }
  return {
    ...release,
    ref,
    name: release.name.replace(/^T3 Code/, "W Code"),
    previous_tag: previousReleaseTag({
      channel,
      tag: release.tag,
      tags: channel === "stable" ? stable : tags,
    }),
  };
}

// Require the exact Windows assets before creating a draft. The preview has no
// update metadata and is never promoted into either feed.
function releaseFiles({ channel, tag, target }, folder = "windows", notesFile = "release-notes.md") {
  const files = [folder + "/W-Code-" + channel + "-win-x64-Setup.zip"];
  const notes = [
    "Extract the entire Windows x64 Setup ZIP and run the setup executable beside the `.installer` folder.",
  ];
  if (channel === "preview") {
    notes.unshift("Preview of " + target + ". Automatic updates are disabled.", "");
  } else {
    const nightly = channel === "nightly";
    const prefix = folder + "/" + (nightly ? "canary" : "stable") + "-win-x64-";
    const manifest = prefix + "release.json";
    const release = JSON.parse(JSON.parse(fs.readFileSync(manifest, "utf8")).release);
    if (
      "v" + release.version !== tag ||
      release.revision !== target ||
      release.channel !== (nightly ? "canary" : "stable")
    )
      throw Error("Release metadata mismatch.");
    files.push(
      manifest,
      prefix + "checksum.json",
      prefix + "update.json",
      prefix + (nightly ? "WCodeBun-canary.tar.zst" : "WCodeBun.tar.zst"),
    );
    notes.push("", "## What's changed", "");
    for (const { hash, subject } of release.changes[0].commits) {
      notes.push("- " + subject.replaceAll("@", "@\u200b") + " (" + hash.slice(0, 8) + ")");
    }
  }
  fs.writeFileSync(notesFile, notes.join("\n"));
  return files;
}
module.exports = { planRelease, releaseFiles };
