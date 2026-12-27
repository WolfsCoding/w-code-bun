import type { Database } from "bun:sqlite";
import type { AccountRef } from "@w-code/agents/accounts";
import { TextError } from "@w-code/agents/textGeneration";
import type { Preferences } from "@w-code/preferences";
import { guidePrompt, hiddenFiles, readStops, stopsSchema, type ReviewGuide } from "@w-code/pulls/guide";
import type { PullFile, PullRef } from "@w-code/pulls/model";
import type { PullProvider } from "@w-code/pulls/provider";
import { writerSettings, type textWriter } from "./texts";

const PAGES = 10;

/** Guides can have a model of their own. Everything else about the call stays the same. */
function guideSettings(settings: Preferences): Preferences {
  const { guideProvider, guideModel } = settings;
  if (guideProvider === "text") return writerSettings(settings);
  const key = guideProvider === "codex" ? "codexTextModel" : "claudeTextModel";
  return {
    ...settings,
    textProvider: guideProvider,
    textAccount: settings.guideAccount,
    textEffort: settings.guideEffort,
    [key]: guideModel || settings[key],
  };
}

/** Review guides, the latest one per pull request. Its address names it, whatever service it is on. */
export function pullGuides(db: Database, texts: ReturnType<typeof textWriter>) {
  db.run("CREATE TABLE IF NOT EXISTS pullGuides(url TEXT PRIMARY KEY, guide TEXT NOT NULL)");
  return {
    read(url: string): ReviewGuide | null {
      const saved = db
        .query<{ guide: string }, [string]>("SELECT guide FROM pullGuides WHERE url=?")
        .get(url);
      return saved && JSON.parse(saved.guide);
    },
    /**
     * The model gets the diff as text and no checkout. A checkout of someone else's branch could
     * bring agent settings and hooks of its own.
     */
    async write(
      service: PullProvider,
      { url, ...ref }: PullRef & { url: string },
      job: AccountRef & { thread: string; settings: Preferences },
    ) {
      let sha = "";
      let partial = false;
      const files: PullFile[] = [];
      const { stops: answer } = await texts.write({
        ...job,
        settings: guideSettings(job.settings),
        kind: "guide",
        about: url,
        keys: ["stops"],
        schemas: { stops: stopsSchema },
        async prompt() {
          const detail = await service.detail(ref);
          for (let page = 1; page <= PAGES; page++) {
            const rows = await service.files(ref, page);
            files.push(...rows);
            if (rows.length < 30) break;
          }
          if (!files.length) throw Error("This pull request changes no files.");
          sha = detail.sha;
          partial = files.length < detail.changedFiles;
          // The files are those of the newest commit, which can be another one by now.
          if ((await service.detail(ref)).sha !== sha)
            throw Error("New commits arrived while the pull request was read. Try again.");
          return guidePrompt(detail, files, { instructions: job.settings.guideInstructions });
        },
      });
      const stops = readStops(answer, files);
      if (!stops) throw new TextError("The model gave no usable guide.");
      const date = new Date().toISOString();
      const guide: ReviewGuide = { sha, date, stops, hidden: hiddenFiles(files), partial };
      db.query("INSERT OR REPLACE INTO pullGuides VALUES(?,?)").run(url, JSON.stringify(guide));
      return guide;
    },
    cancel: (url: string) => texts.cancel("guide", url),
  };
}
