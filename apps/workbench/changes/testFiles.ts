// Adapted from T3 Code packages/shared/src/changedFileKind.ts.
const generated =
  /(^|\/)(__generated__|_generated|generated)\/|(^zz_generated\.|\.generated\.|\.gen\.|\.min\.(js|css)$|\.map$)|(^|\/)[^/]*(\.lock|-lock\.(json|yaml)|\.lockb)$/i;
const testFolder =
  /(^|\/)(__tests?__|__fixtures__|__mocks__|__snapshots__|cypress|e2e|evals|specs?|tests?|testdata|fakes|fixtures?|mocks?|stubs)\//i;
const testName =
  /\.(test|spec|e2e|eval|stories|mocks?|fixtures?|stubs?|fakes?)\.[^.]+$|\.snap$|\.(test|spec)-d\.[cm]?[jt]sx?$|\.cy\.[cm]?[jt]sx?$|_(tests?|spec)\.[^.]+$|^test_.+\.py$|^tests\.py$|^conftest\.py$|^(vitest|jest)\.setup\.[^.]+$/i;
// These keep their case: `FooTest.java` and `MockClock.ts` are for tests, `Latest.java` and `Mockup.ts` are not.
const testClass = /(Tests?|Spec)\.(java|kt|kts|scala|groovy|cs|php|swift|m)$/;
const mockName = /^([Mm]ocks?|[Ff]ixtures?|[Ss]tubs?|[Ff]akes?)([-_.A-Z]|$)/;

/** Whether a changed file only serves tests, by the usual naming of files and folders. */
export function isTestFile(path: string) {
  if (generated.test(path)) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return testFolder.test(path) || testName.test(name) || testClass.test(name) || mockName.test(name);
}
