import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { DiagnosticsReports, makeReports, ReportError, type ReportSources } from "./reports";

const sources: ReportSources = {
  system: () => ({
    desktop: true,
    app: "1",
    runtime: "runtime",
    system: "system",
    cores: 4,
    uptime: 5,
    memory: { total: 1024, free: 500 },
  }),
  events: () => [],
  processes: async () => {
    throw Error("not available");
  },
};

test("a failed refresh leaves the inspected report available for saving", async () => {
  let written = "";
  let revealed = 0;
  let fail = false;
  const layer = DiagnosticsReports.layer({
    ...sources,
    tools: async () => {
      if (fail) throw Error("failed refresh");
      return [["Git", "1.0"]];
    },
    write: async (text) => {
      written = text;
    },
    reveal: () => {
      revealed++;
    },
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const reports = yield* DiagnosticsReports;
      expect((yield* Effect.flip(reports.save)).message).toContain("no report");
      const report = yield* reports.read;
      expect(report.processes).toBeUndefined();
      fail = true;
      expect((yield* Effect.flip(reports.read)).operation).toBe("collect");
      expect(yield* reports.save).toBeTrue();
    }).pipe(Effect.provide(layer)),
  );
  expect(written).toContain("Git 1.0");
  expect(written).not.toContain("failed refresh");
  expect(revealed).toBe(1);
});

test("a failed write does not reveal the report", async () => {
  let revealed = false;
  const reports = makeReports({
    ...sources,
    write: async () => {
      throw Error("disk full");
    },
    reveal: () => {
      revealed = true;
    },
  });
  expect((await Effect.runPromise(reports.read)).tools).toEqual([]);
  await expect(Effect.runPromise(reports.save)).rejects.toBeInstanceOf(ReportError);
  expect(revealed).toBeFalse();
});
