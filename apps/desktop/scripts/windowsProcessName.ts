import { NtExecutable, NtExecutableResource, Resource } from "resedit";

// Task Manager reads FileDescription from the process that owns the window.
// Electrobun launches bin/bun.exe by name, so keep its filename intact.
if (process.env.ELECTROBUN_OS === "win") {
  const cwd = process.env.ELECTROBUN_BUILD_DIR;
  if (!cwd) throw Error("Missing Electrobun build directory");
  const files = [...new Bun.Glob("*/bin/bun.exe").scanSync({ cwd, absolute: true })];
  if (files.length !== 1) throw Error(`Expected one bundled bun.exe in ${cwd}`);

  const file = Bun.file(files[0]);
  const exe = NtExecutable.from(await file.arrayBuffer());
  const resources = NtExecutableResource.from(exe);
  const versions = Resource.VersionInfo.fromEntries(resources.entries);
  if (!versions.length) throw Error("Missing version information in bundled bun.exe");
  for (const version of versions) {
    for (const language of version.getAllLanguagesForStringValues()) {
      version.setStringValues(language, { FileDescription: "W Code", ProductName: "W Code" });
    }
    version.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);
  await Bun.write(file, exe.generate());
}
