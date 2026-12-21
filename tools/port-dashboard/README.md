# W Code port dashboard

Open [the live dashboard](C:/Users/Poyixq/code/w-code-bun/.port/dashboard/index.html) as a local file in a browser with JavaScript enabled. Keep the sibling `data.js` in place. A static file viewer may only show the HTML source.

The page follows the latest timestamped report. Select any area, judge or coordination row to keep its report open. **Follow latest** resumes automatic selection. **Open thread** uses the registered T3 Code link. The operating system needs a handler for `t3-thread://`. Screenshots open locally at full size.

## Run from the project root

Once the live manager report has moved on, add `--revision <commit>` to `snapshot.ts` and `verify.ts`. Both then rebuild that milestone from `.port/reviews/<commit>/manager.json`.

For a measurement correction, keep the original gallery and captures in place. Check the revised measurements with `bun tools/port-dashboard/snapshot.ts --draft` and `bun tools/port-dashboard/verify.ts --draft --no-screenshots`. Then use `bun tools/port-dashboard/snapshot.ts --correction` to create a separate corrected gallery. Add `--thread` for the highlights copy. Each corrected file is write-once. Run `bun tools/port-dashboard/watch.ts refresh` to update the live link without restarting the watcher.

Check the existing watcher before restarting it. A second start reports the existing PID and exits.

```powershell
bun tools/port-dashboard/watch.ts status
bun tools/port-dashboard/watch.ts stop
bun tools/port-dashboard/watch.ts start
```

The last command runs in the foreground. For a hidden background start or restart, use the following after stopping the existing watcher.

```powershell
$root = 'C:/Users/Poyixq/code/w-code-bun'
Start-Process -FilePath (Get-Command bun).Source -WindowStyle Hidden -WorkingDirectory $root -ArgumentList "$root/tools/port-dashboard/watch.ts" -RedirectStandardOutput "$root/.port/dashboard-watch.log" -RedirectStandardError "$root/.port/dashboard-errors.log"
```

Run `bun tools/port-dashboard/watch.ts refresh` and reload the page to update the template, styles, client and current gallery captions while the original watcher keeps publishing data. Restart for changes to the watcher itself. The watcher runs locally until stopped or the session ends. It does not install a startup task or open a network port.

## Data and checks

Select **View report** on the main branch summary for integrated captures. The first batch covers `a38c254` with native and Chromium views. The second covers `dd27baa` in Chromium with GitHub fixtures and local Connect. Live W Code references appear separately. A new-thread draft and an existing conversation draft exercise different states.

The [a5675d9 gallery](C:/Users/Poyixq/code/w-code-bun/.port/dashboard/milestone-a5675d9.html) follows report order. Select either supplemental Chromium view and choose **Show live W Code** to switch to its matched reference. Both workbench comparisons use the same build with different fixture states. The full-width chat capture has no separate pixel score.

The [78e279b gallery](C:/Users/Poyixq/code/w-code-bun/.port/dashboard/milestone-78e279b.html) includes seven WebView2 views, twenty Chromium views and two live references. The aligned scenes use two simulated text-only turns with recorded start and finish events. Their measured durations produce a second work row that remains different from the reference. The native startup rejection is tracked separately from the interaction checks.

The [ac7436b gallery](C:/Users/Poyixq/code/w-code-bun/.port/dashboard/milestone-ac7436b.html) includes eight WebView2 views, 23 Chromium views and three live references. It opens on the expanded **Preparing workspace** row. Select a comparison bar to inspect its scene, then use **Show live W Code** to switch to the corresponding reference. The four percentages measure separate fixtures. The native harness recorded no page errors during startup, reload or interaction.

The [aa358f0 gallery](C:/Users/Poyixq/code/w-code-bun/.port/dashboard/milestone-aa358f0.html) follows the 43 selections in the manager report. The live dashboard checks `.port/reviews/<commit>/` for current verdicts before promotion when the judge's live report still names the previous revision. It keeps older verdicts visible. For sorting, timestamps more than one minute ahead of the report file's modification time fall back to that file time. The detail pane keeps the supplied timestamp.

The local archive at `C:/Users/Poyixq/code/w-code-bun/.port/dashboard/baseline.json` preserves the Opus and Fable verdicts, dates and gap counts from the original reports for `0daeb6b`. Keep it alongside the generated files. When the judges review a later revision, each row shows the original verdict beneath the current one.

The watcher reads `C:/Users/Poyixq/code/w-code-bun/.port/threads.json` and `C:/Users/Poyixq/code/w-code-bun/.port/reports/*.json`. It regenerates files inside `.port/dashboard/` on changes. A five-second rescan catches missed events. The visible page rereads the sibling script every 2.5 seconds and on return to the tab. A heartbeat every 15–20 seconds keeps the Live indicator current. After 45 seconds without one the page displays Stale and retains the latest data.

Counts are limited to the 14 feature areas. Reporting means a readable report with a status. Marked complete counts explicit completion statuses in `model.ts`. Reported gaps and evidence reflect supplied list entries. Evidence may include inspections or commits as well as tests. Theme, judges and coordination appear separately. Judge findings may overlap with each other and with feature reports.

## Generate and verify a milestone

1. Run `bun tools/port-dashboard/snapshot.ts`. It reads the manager's revision and ordered selections, test and interaction logs, comparison logs and available verdicts. It writes `.port/dashboard/snapshot.html` and the current revision's `milestone-<commit>.html`. Earlier revisions keep their own files.
2. With the watcher active, run `bun tools/port-dashboard/verify.ts`. It checks the complete PNG inventory against `captures.json`, including hashes and timestamps. Playwright checks selection order, labels, archived verdicts, live updates, viewport sizes, reference switches and chart values. Isolated test data stays in `.port/dashboard/verify/`.
3. Preview the snapshot with `html_preview`, then use `html_render` with the measured height.

A batch whose screenshots all come from owner folders, without a `captures.json` in `.port/shots/manager/<commit>/`, is an owner batch. The `ownerFolders` and `ownerComparisons` lists in `scenes.ts` label each capture by owner and commit and define its W Code pairs. The milestone records each PNG's SHA-256 and modified time. It scores only triplets of the same size and compares stored pixel values without colour conversion. `verify.ts` recomputes the hashes and scores, and checks with Git that each owner commit's files are unchanged on the integrated commit.

The scene catalog in [scenes.ts](C:/Users/Poyixq/code/w-code-bun/tools/port-dashboard/scenes.ts) defines comparison pairs and optional display labels. Unknown scenes use readable names from the relative path. Top-level desktop, composer, explorer and extensions captures and directories named `native` or starting with `native-` use WebView2. Other versioned captures use Chromium. Add an entry to `comparisons` for a new matched pair and its viewport log. Existing scenes need no revision-specific edits.
