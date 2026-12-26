// Adapted from T3 Code packages/shared/src/changedFileKind.ts.
const generated = [
  /(^|\/)(__generated__|_generated|generated)\//i,
  /(^|\/)([^/]*(\.lock|-lock\.(json|yaml)|\.lockb|\.lockfile|\.lock\.(hcl|json))|npm-shrinkwrap\.json|package\.resolved|go(\.work)?\.sum|packages\.lock\.json)$/i,
  /(^|\/)zz_generated\.|\.(generated|gen)\.|\.min\.(js|css)$|\.map$/i,
  /_generated\.(go|h|rs|swift|dart)$|\.designer\.cs$|\.g(\.i)?\.cs$|\.(g|freezed)\.dart$/i,
  /\.(connect|sql|twirp)\.go$|_(easyjson|templ)\.go$|(^|\/)wire_gen\.go$/i,
  /\.pb\.((gw|validate)\.)?go$|\.(pb|grpc)\.swift$|\.pb(grpc|enum|json|server)?\.dart$|\.pb\.(cc|h)$|\.pb-c\.[ch]$|_pb2(_grpc)?\.pyi?$|_pb\.(js|ts|d\.ts|rb)$/i,
];
const folders = [
  /(^|\/)(__tests?__|__fixtures__|__mocks__|__snapshots__|cypress|e2e|evals|specs?|tests?|testdata|testfixtures|fakes|fixtures?|mocks?|stubs)\//i,
  // A .NET project such as `Shop.Tests/`, an Xcode target such as `ShopUITests/` and a Gradle
  // source set such as `src/androidTest/kotlin/`. `src/speedTest/index.ts` can be product code.
  /\.([A-Z][A-Za-z0-9]*)?Tests?\//,
  /[^/]Tests\/.*\.(swift|mm?|h|plist)$/,
  /(^|\/)src\/[a-z]\w*Test\/((assets|groovy|java|kotlin|res|resources|scala)\/|AndroidManifest\.xml$)/,
  // `SVGTests.cpp` alone can be product code.
  /(^|\/)unittests\/.*\.(cc|cpp|cxx|mm|h|hpp)$/i,
  /(^|\/)(ut|ft|unittests|localtests)_[^/]*\/(.*\/)?[^/]*[Tt]ests?\.(cc|cpp|cxx)$/i,
];
const names = [
  /\.(test|spec|e2e|eval|stories|mocks?|fixtures?|stubs?|fakes?)\.[^.]+$|\.snap$|\.(test|spec)-d\.[cm]?[jt]sx?$|\.(cy|story)\.[cm]?[jt]sx?$/i,
  // `API_SPEC.md` is a specification.
  /_tests?\.[^.]+$|_spec\.(?!(mdx?|markdown|rst|adoc|txt)$)[^.]+$|_unittests?\.(cc|cpp|cxx|mm|h|hpp)$|_(mocks?|fakes?)\.go$/i,
  /^test_.+\.py$|^tests\.(py|rs)$|^conftest\.py$|^(vitest|jest)\.setup\.[^.]+$|^(test|spec)\.([cm]?[jt]s|[jt]sx)$|^test[-_]?fixtures?\.([cm]?[jt]s|[jt]sx)$/i,
  /\.tftest\.(hcl|json)$|\.(bats|feature|robot)$|\.tests\.ps1$/i,
  // These keep their case: `FooTest.java` and `MockClock.ts` are for tests, `Latest.java` and
  // `Mockup.ts` are not, and `Order.Approved.cs` is a partial class.
  /(Tests?|Spec)\.(java|kt|kts|scala|groovy|cs|php|swift|m)$|Tests?\.mm$/,
  /\.(approved|verified)\.(cs|csv|html|json|md|sql|txt|xml|ya?ml)$/,
  /^([Mm]ocks?|[Ff]ixtures?|[Ss]tubs?|[Ff]akes?)([-_.A-Z]|$)/,
];

/** Whether a changed file only serves tests, by the usual naming of files and folders. */
export function isTestFile(path: string) {
  if (generated.some((pattern) => pattern.test(path))) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return folders.some((pattern) => pattern.test(path)) || names.some((pattern) => pattern.test(name));
}
