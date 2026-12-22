# Language services

The editor knows a kind of file through two registries. `registerLanguage` in `../languages.ts` names a language, its extensions, its comment markers and an optional Lezer parser for colors. `registerService` in `services.ts` gives language ids a `LanguageService` from `protocol.ts`: diagnostics, suggestions, hover, signature help, go to definition, highlights, formatting, quick fixes, rename and tag closing. Every method is optional, and the editor falls back to plain text behavior for what a service leaves out. Both are exported from the package, so a plugin can add a language the same way the built-in ones are added. The workbench does not load plugins yet. Files over 200,000 UTF-16 units get no service.

Two services ship with the editor. Each runs in a worker that a Bun macro packs at build time into a gzip asset under `generated/`, which Git ignores. The file loader copies the asset to the output with a content hash, so neither worker enters `main.js`. The client fetches the asset on first use, decompresses it with DecompressionStream and starts the worker from a blob URL. Only the packed script runs: a worker reads text and never runs code or compiler plugins of the project. Without worker support the editor keeps suggesting words from open files.

## TypeScript and JavaScript

`typescript/` packs the installed TypeScript compiler with all of its standard library declarations. The worker serves `.ts`, `.tsx`, `.js`, `.jsx` and their module variants the way tsserver does. A file belongs to the nearest `tsconfig.json` or `jsconfig.json` that includes it, with what it extends and the `paths` and `types` it names read from disk. A file outside every configuration gets an inferred project, where JavaScript is only checked with `// @ts-check`.

The worker reads the workspace through the host's `sourceFiles` method, which the workbench hands over with `serveProjectFiles`. The requests are synchronous, because the compiler's host interface is. They stay inside the workspace root, follow links only when they end inside it, and include `node_modules`, so installed types such as `@types/bun` resolve. Open buffers lie over the files on disk, up to 64 buffers and 2,000,000 units. Without `serveProjectFiles` the service only sees open files.

Call `projectFilesChanged()` after anything writes files outside the editor. The worker also looks at the disk again on its own. One worker serves every editor group in the window and stops after ten idle minutes. A rename answers with edits for every file it touches, and the editor's owner applies those of other files through `onEdits`. It changes all of them or none. The workbench puts back the files it wrote when a later one fails, and the editor then takes its own edit back.

## HTML, CSS and JSON

`web/` packs Microsoft's `vscode-html-languageservice`, `vscode-css-languageservice` and `vscode-json-languageservice`. Each request carries the whole text, so this worker keeps no state. Each style sheet inside a page gets the CSS service on its own, so a mistake in one stays in it. Scripts inside a page are colored, as TypeScript when the tag names it in `type` or `lang`, and get no service. Ctrl+/ inside a script or a style sheet uses that language's markers. JSON is checked for syntax and duplicate keys, and `.jsonc`, `tsconfig.json` and `jsconfig.json` may hold comments and trailing commas.

The worker packs two schemas from SchemaStore, kept as published in `web/schemas/`. `package.json` gets one, and `tsconfig.json`, `jsconfig.json` and their `tsconfig.*.json` variants get the other. A file that names either in `$schema` gets it too. They give keys and values to suggest, descriptions to show and types to check. Nothing is fetched, so any other schema, named by a file or by a packed schema, checks nothing. Other JSON files get suggestions from their own text.

## Keys

| Key                | Action                                             |
| ------------------ | -------------------------------------------------- |
| Ctrl+Space         | Suggestions                                        |
| Ctrl+Shift+Space   | Parameter help                                     |
| Ctrl+K then Ctrl+I | What the service knows about the name at the caret |
| F8 / Shift+F8      | Next / previous problem                            |
| F12 or Ctrl+click  | Go to definition                                   |
| F2                 | Rename                                             |
| Ctrl+.             | Quick fixes                                        |
| Shift+Alt+F        | Format the file                                    |

Run `bun test packages/editor` to exercise the workers and the browser integration.
