# Local TypeScript service

Bun runs the macro in `pack.ts` during the browser build. It reads the installed TypeScript compiler, its ES2024 and DOM declaration graph, licenses and the worker entry point. The file loader copies the generated gzip asset to the output with a content hash. The generated file is ignored in Git. Building requires the existing TypeScript development dependency and a writable generated directory.

A TS or JS editor requests the local asset after 450 ms without an edit, or sooner on a completion or hover request. The client decompresses it with DecompressionStream and launches a dedicated worker shared by editor groups in the window. An idle worker shuts down after 60 seconds. Only the packaged worker script runs. Workspace files reach the language service through text snapshots.

The current file and other open TS, TSX, JS and JSX buffers form a virtual project. The project is limited to 64 buffers and 2,000,000 UTF-16 units total. Files over 200,000 units skip the worker. The worker does not load project configuration, installed packages, plugins or unopened files. It suppresses unresolved import diagnostics for this reason. Each check returns at most 100 problems. The editor keeps local word suggestions available while the service starts and if the browser lacks worker support.

Use Ctrl+Space for suggestions, F8 or Shift+F8 to visit diagnostics and Ctrl+K followed by Ctrl+I for quick info. Hovering over a token shows its type and any diagnostic. Run `bun test packages/editor` to exercise the browser integration.
