# Ghostline issue panel (Custom UI)

Vite + React app for the `jira:issuePanel` "Ghostline · Proof of Fix" and the compact `jira:issueContext`
status view (same resource; the app switches on `context.moduleKey`). Built to `static/panel/build`.

```bash
npm ci && npm run build      # production bundle for forge deploy
npm run dev:mock             # local preview with a simulated @forge/bridge
```

Mock preview: open `http://localhost:5173/?scenario=<name>` with `empty`, `needs-baseline`, `baselined`, `not-visible` (the before photo does not show the problem),
`verifying`, `pass`, `fail`, `uncertain`, `override_pass`, `copied`, `nokey`, `context`, `sample`, `sample-review` (the sample after photo already open on the line-up review step), `after-removed` (a verified fix whose after photo was later removed from the work item; `&ctx=1` shows it in the issue-context view, where the status reads **After photo removed**), `already-queued` (**Verify fix again** while another request holds the check: "No new check was started") or `cameback` (a baselined work item that repeats two earlier ones: the "came back" strip; `fail` shows it on a verdict). Add `&recur=hidden` or `&recur=error` to see the strip fall back to the one-line note. Under the strip is the repair history of the spot (two earlier visits on `cameback`, one on `fail`): `&visits=4` walks a longer chain, `&history=hidden` hides one earlier visit, `&history=error` leaves the section out and `&history=slow` holds the lookup for 20 s (the section keeps its room). Under the history is the root-cause work item: by default none is linked and **Open a root-cause work item** creates the mock FAC-13 after a confirmation step; `&rootcause=open`, `closed` or `hidden` starts with one linked, `&rootcause=denied` is a user who may not create work items (one line, no button), `&rootcause=error` a create Jira refuses, `&rootcause=warn` one Jira would not label and `&rootcause=slow` holds the lookup for 20 s. The two sample scenarios show the sample tour strip; `&case=live-05` moves it to another stop (`live-01` to `live-08`), `&siblings=error` shows it without links and `&siblings=few` as a site with only three of the samples. Add `&gate=off` (the Done gate is
not on the project's workflow, for example `?scenario=fail&gate=off`), `&gate=unenforced` (the settings leave the project out: "Checked, never blocked"), `&gate=unknown`, or `&unsure=allow` (the settings let unsure checks through, for example `?scenario=uncertain&unsure=allow`) to any of them. `&crops=badbox` on a verdict scenario answers a malformed box for the before close-up, which then shows the whole stored crop with no mark (for example `?scenario=fail&crops=badbox`). The mock lives in
`src/dev/mockBridge.js`. It is aliased in only for `--mode mock` and never ships in the Forge build.

## Screens
1. **No photos.** Explains how to attach a before photo.
2. **Baseline.** Shows the before photo with the defect box (SVG in the `analysedSize` space), the defect label
   and description, and the **Capture after photo** button. If the before photo has not been analysed yet, the
   panel requests `requestBaseline` and polls until the analysis is ready.
3. **Capture.** Shows the live camera (`getUserMedia`, environment facing) under a translucent ghost of the before
   photo, or under its Sobel edges. Every 300 ms it computes a live alignment score: normalized cross-correlation
   (NCC) on a 64×48 grayscale image, plus a shift search that drives the pan/tilt hint. Then: Snap → confirm →
   JPEG compression under 350 KB of base64 → `uploadAfterPhoto`. If the camera is unavailable or blocked, the
   panel falls back to a file input with `capture="environment"`, using the same ghost and score.
4. **Verifying.** Shows the pipeline stages and polls `getState` every 2.5 s, with a 4-minute timeout notice.
5. **Verdict.** Shows Pass, Fail, Uncertain or an override, with:
   - the confidence;
   - three answer chips;
   - flag chips;
   - the reasons;
   - before/after images with `afterRegionBox` and `remainingDefectBox`;
   - the evidence image.

   The available actions are Close as verified, Re-capture, Re-run, and opening the review queue.

## EXIF
Re-encoding the photo on a canvas drops EXIF, so `src/lib/jpeg.js` writes a minimal EXIF block back into the
JPEG:
- **Live capture:** `DateTimeOriginal` is set to the moment of the snap.
- **Picked file:** the original file's own `DateTimeOriginal` and GPS are carried over. They are never refreshed,
  so the forensic checks still catch old or reused photos.

Pure logic lives in `src/lib/{vision,geometry,jpeg,status}.js` and is unit-tested in `test/ui-panel.*.test.js`.
