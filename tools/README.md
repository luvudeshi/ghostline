# tools/: run the real pipeline locally

These tools run Ghostline's production verification code (`src/pipeline/analyze.js`: forensics, then Claude localize, crop and compare, then the claim check and the verdict combiner) on local image files, with no Jira or Forge. Use them to tune prompts and rehearse the demo.

All commands run from the repo root on Node 22.15 or later. `--import ./tools/shims/register.mjs` is required. It maps `@forge/api`, `@forge/kvs`, `@forge/sql`, `@forge/events` and `@forge/resolver` to local stubs:
- `fetch` is the real fetch. Calls are timed and their token usage is recorded.
- Jira APIs throw "not available locally".
- KVS, queues and SQL are in-memory or no-op.

```bash
export ANTHROPIC_API_KEY=...          # optional; without it only forensics run, and the verdict is uncertain
```

## One pair: `verify-local.mjs`

```bash
node --import ./tools/shims/register.mjs tools/verify-local.mjs \
  --before b.jpg --after a.jpg --summary "Leaking tap in kitchen 2" \
  [--description "..."] [--comment "Replaced washer, no more drip"] \
  [--model claude-sonnet-5-5] [--threshold 70] [--created 2026-12-01T09:00:00Z] \
  [--other x.jpg,y.jpg] [--out out/] [--json] [--no-color]

# or take before/after/summary/comment from a fixture folder (explicit flags still win)
node --import ./tools/shims/register.mjs tools/verify-local.mjs --case fixtures/photos/fail-still-broken

tools/verify-local.sh ...             # same thing, callable from any directory
```

The tool runs the baseline step and then the verify step, and prints:
- the baseline (defect label and box);
- the three answers with confidences and reasons;
- the verdict, confidence, reasons and forensic flags;
- per-step timings, and Claude calls, tokens and an estimated cost (list prices in `lib/telemetry.mjs`).

It writes these files to `tools/out/verify-<ts>-<summary>/`:
- `evidence.png`: the same side-by-side card the app attaches to the issue.
- `debug.png`: also shows the crop regions sent to the compare step (amber), the matched after region (green) and the defect boxes (red).
- `result.json`: the full Baseline, Verdict, `verdict.analysis` and every Claude call.

The issue creation time defaults to the before photo's EXIF capture time. `--other` adds photos "already attached to other issues" so the reused-photo check can fire. `--case` does this automatically for `reuseAfterFrom`.

## All fixtures: `eval.mjs`

```bash
node --import ./tools/shims/register.mjs tools/eval.mjs [--only pass-tile,history/0] [--model claude-sonnet-5-5] [--concurrency 3]
# also: --threshold N  --dir fixtures/photos  --out dir  --no-cross  --no-png  --no-color
tools/eval.sh ...
```

The tool runs every `fixtures/photos/<case>/` and `history/<nn>/` that has before and after photos (or `reuseAfterFrom`) and a `meta.json`. Folders starting with `_` are skipped. It compares each verdict with `meta.expected`, then prints:
- a line per case;
- accuracy and per-class recall;
- the confusion matrix (rows are expected, columns are actual);
- **unsafe passes**: a PASS where a human expected fail or uncertain. This is the number to drive to zero.
- missed fails and over-cautious verdicts;
- average and maximum latency, and the total estimated cost.

It writes `tools/out/eval-<ts>.json` (every case, with answers, reasons, boxes and calls) and evidence PNGs to `tools/out/eval-<ts>/`.

The reuse check simulates the live photo index. Each case sees the before and after photos of the cases that would already be in Jira: history first, then live cases, with `reuseAfterFrom` and `recurrenceOf` targets first. `--no-cross` turns this off. Reviewer calibration exemplars are empty locally. Recurrence detection (`recurrence.js`) is not part of `verifyFix`, so the eval does not score it.

## Tests

`npx vitest run test/tools.test.js` covers the pure helpers in `tools/lib/` (args, scorecard, telemetry, case discovery, report). It needs no network.
