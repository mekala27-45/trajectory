# trajectory web

The leaderboard, the task pages, the trajectory replay and the failure taxonomy. Next.js 15 App
Router, TypeScript, Tailwind v4, Recharts, TanStack Table.

Main routes:

| Route         | What it is                                                                       |
| ------------- | -------------------------------------------------------------------------------- |
| `/`           | Leaderboard. One row per model, suite and sandbox backend, plus the task list.   |
| `/reliability` | Compare paired trials, filter regressions and export a reusable release policy. |
| `/agents` | Inspect handoffs, errors and reported costs in an ATIF agent report. |
| `/guide` | Guide to reading evaluations and interpreting their limits. |
| `/tasks/[id]` | One task: what is broken, and every model's result on it with the spread.        |
| `/runs/[id]`  | Trajectory replay. Every step, its arguments, its output, and the modes flagged. |
| `/failures`   | The ten failure modes, their definitions, and their distribution.                |

## Agent map

Open `/agents/` and select **Patch author**. Steps 3 and 5 delegate to the same
test runner. **Find error** reveals the failing step even inside a collapsed branch.
This six-agent example is synthetic. The $0.091 subtotal excludes an unpriced step.
An ending describes the last agent turn and says nothing about the task verdict.

For your own trace, run the following command with the Trajectory CLI installed.

```sh
trajectory agent-report trace.json > report.json
```

Choose **Open report** and select `report.json`. The viewer reads the summary in
your browser and never follows external references. Each embedded agent contributes
its own reported cost once, even after multiple handoffs. Dashed lines indicate
children without a matching parent handoff. Reports are limited to 1 MiB, 250 agents
and 24 levels below the root.

### Compare two runs

Choose **Compare example** to see a synthetic retry disappear and an error move
from the test runner to the reviewer. For local data, use **Open report** for the
baseline and **Compare report** for the candidate. Select either side of a change
to inspect that agent in its original tree. Opening a new baseline clears the pair.

The comparison matches exact names under paired parents. IDs may change between
runs. Ambiguous matches and their descendants stay unpaired. Renames or moves
appear as removals and additions. The comparison tracks error presence, error
step counts, endings, local reported costs and incoming handoff counts. It counts
missing and external references separately. An embedded child can have zero
recorded handoffs. Step locations and link order are visible in the individual
trees and do not affect pairing.

The cost difference is candidate minus baseline. Both runs need a price on every
agent, no unpriced steps and no unresolved references. A reported zero is valid.
The viewer cannot verify that two reports describe the same task.

## Release check

[Open the comparison](https://mekala27-45.github.io/trajectory/reliability/) and choose
a baseline and candidate from the same suite, sandbox backend and agent type. Only
panels with at least two agents appear. The UI starts with the first two names in
alphabetical order. Scripted policies stay separate from hosted models.

The comparison pairs records by task and seed and counts a loss when only the baseline
solves the trial. Gains cannot offset losses. A missing or duplicated observation
blocks a pass and is excluded from both displayed rates. A flagged pass still counts
as solved. Records with status `error` stay in the comparison with their original
verdict. Only candidate errors consume the error budget. Check run replays for
interrupted calls before attributing a loss to an agent. The percentages pool all
matched observations. The leaderboard reports the mean and spread across seeds.

A solved run must show a positive total with all hidden tests passed. A summary that
claims a solve with 0 of 3 passing is invalid. An unsolved 0 of 0 stays in the sample
because some runs have no verification. A verifier can also reject a run even when all
counts match. When two known positive totals differ on one trial, the pair is shown as
unpaired, excluded from both rates and held for review.

If a summary also carries a `verification` object, any nested `passed`,
`tests_passed` and `tests_total` values must agree with the summary's `solved`
and test counts. A digest alone is allowed. An explicit `verification: null`
means an unsolved run with 0 of 0 tests and no digest. Conflicting evidence
stops the CLI with exit code 2 before it writes a report or pins a policy.

Select a column in the trial inspector or use the arrow keys. The top mark is the
baseline and the bottom mark is the candidate. The inspector opens on an excluded
trial first, then a lost solve if all trials pair. Check the verdicts and expand
the fingerprints to see exactly what the comparison used. Selection leaves the
release policy and exported report unchanged.

Two agents can both pass 3 of 3 after an assertion changes. New runs carry
`verifier_sha256` so the dashboard and CLI also hold a pair if the digests differ
or only one is present. Both rates exclude that trial. If neither run has a digest,
the report marks the verifier as unknown and keeps the historical count check.
Rerun both agents under the same verifier to resolve a mismatch.

The runner hashes relative paths and file contents in `verify/`, the command,
parser, timeout, expected count and verification environment overrides. Links in
the verifier are rejected. The random canary and agent workspace are excluded.
Matching digests do not establish that the image, harness or runtime was identical.
API deployments need migration `d310fbca2189` before ingesting new runs.

### Replay a saved policy in the browser

Open **Replay a saved policy** on the Reliability page. In the synthetic example,
both agents pass three tests on each task. Choose **Change both verifiers** to
change which tests ran on one task. Expand the mismatch to compare the saved
identity with the two current ones. **Original tests** restores a passing decision.
These examples are separate from the historical runs in the public dashboard.

Choose **Use my files**, select an exported pair or matrix policy and the new
`runs.json`, then choose **Check policy**. The browser uses the CLI scorer and
retains the saved limits and pins. It lists excluded trials, lost solves and
candidate errors under each agent. A matrix passes only if every candidate passes.
Replacing a file clears the decision. Closing the panel clears the local files
from the viewer. The page does not upload the files or persist them in browser storage.

The viewer accepts up to 5 MiB per file, 500 trials, 12 candidates and 10,000
summaries. Use the CLI below for larger inputs. Both accept UTF-8 JSON with or
without a leading byte order mark. Both reject unknown policy and trial fields
so a misspelled setting cannot silently turn off a check. The CLI exits with
code 2 and writes no report or replacement policy in that case.

### Keep the same hidden tests across releases

Suppose both agents pass three tests. Someone replaces an assertion, then reruns
both agents. The two new runs agree with each other, but they used different tests
from the ones you reviewed. A saved policy can now detect that change.

The browser saves `verifier_sha256` for each task and seed with a unique baseline
run and a recorded verifier. The release check shows how many trials have a pin.
Changing the baseline updates that count and the pins in both exports. On replay,
both agents must match the saved value. A changed or missing identity marks the
pair as `policyMismatch`, excludes it from both rates and holds the release.
Unpinned trials and old policies retain the original pairwise check.

To add pins to an existing pair or matrix policy, use a reviewed reference bundle.
Write to a different file so you can inspect the changes before adopting them.

```sh
node --experimental-strip-types web/scripts/reliability.mjs reference.json policy.json --pin-verifiers > pinned.json
node --experimental-strip-types web/scripts/reliability.mjs runs.json pinned.json > report.json
```

The first command requires a complete set of paired trials with matching, known
verifiers for every selected agent. It refuses to replace an existing pin. It
returns 0 for a successful export and 2 for invalid or insufficient evidence.
The second command evaluates the actual release limits. A pin records the tests
used by the reference run. It cannot establish that the reference was trustworthy.

### Compare a release across agents

Select a baseline and set the limits once. The release matrix scores every other agent
in the panel against that baseline. Choose a row to open its paired results. Expand
**Protect critical tasks** to see where candidates lose solves. Check a task to block
any candidate that loses a previously solved seed on that task, even if the overall loss
budget allows it. Choose **Protected losses** to replay those trials.

For example, a baseline solves task A and misses task B. A candidate solves B and misses
A. With a 50% target and one allowed loss the pair passes. Protecting A switches it to
hold. The hidden test verdicts and the measured solve rate stay the same.

**Export matrix policy** saves the full candidate roster, baseline, tasks, seeds, limits
and any protected tasks. Use **Export matrix report** for the decisions, per-candidate
counts and paired evidence. A matrix passes only if every candidate passes. Adding or
dropping an agent requires a review of the saved roster.

**Export policy** saves the agents, limits and observed list of task and seed pairs.
Review it against your intended suite, then commit the file in your own project before
collecting the next results. **Export report** also includes the paired observations,
replay IDs, counts and reasons for a hold. The public demo never submits either file.

From the repository root with Node 22.6 or later and a generated data bundle:

```sh
node --experimental-strip-types web/scripts/reliability.mjs web/public/data/runs.json
node --experimental-strip-types web/scripts/reliability.mjs web/public/data/runs.json policy.json > report.json
node --experimental-strip-types web/scripts/reliability.mjs web/public/data/runs.json matrix-policy.json > matrix-report.json
```

The first command lists available panels. Use either of the other commands in CI.
Both return 0 for pass, 1 for hold and 2 for invalid input, including changes in
the trial list. An invalid input writes a diagnostic to stderr and no JSON. Existing
pair policies may omit `protectedTasks`. Each summary in `runs.json` must include
`tests_passed` and `tests_total` as nonnegative integers. Both exports include the
same comparison fields. Use the original summaries for additional metrics such as cost.

The UI and CLI share [one scorer](src/lib/reliability.ts). It indexes the panel by
agent, task and seed once, then reuses that index for the entire matrix. The example limits are
editable. They do not establish statistical significance. Keep the harness, task
definitions, scoring and budgets consistent for comparisons over time. The summaries
cannot confirm those controls or detect trials absent from the first export.

### How seed choices affect the lead

Expand **Seed sensitivity** to compare one shared seed across all tasks with one paired seed selected independently for each task. Counts include distinct seeds even if their verdicts match. Tasks with one seed contribute a fixed result. A missing or repeated trial disables this analysis. The second row keeps only complete selections with no errors on either side.

This is a descriptive check over recorded choices. It leaves the release rule and both pooled solve rates unchanged. The JSON report adds `seedSensitivity`, including exact counts as decimal strings. For comparisons across multiple result bundles, see [Trajectory Lab](../lab/README.md).

## Two data sources, one client

`src/lib/api.ts` is the only place that reads data. It has two implementations behind one set of
functions (`getIndex`, `getLeaderboard`, `getTasks`, `getTaskResults`, `getRun`, `getFailures`,
`listRuns`), and no page knows which one it is talking to.

**The committed bundle (the default).** With `NEXT_PUBLIC_API_URL` unset, the client reads the JSON
in `public/data` off the file system at build time. That is what makes the demo work for a stranger
with no key, no account and no network: `npm run build` emits a fully static site from the recorded
runs that ship with the repository.

**A live API.** With `NEXT_PUBLIC_API_URL` set, the same functions call the results API
(`/v1/leaderboard`, `/v1/tasks`, `/v1/tasks/{id}/results`, `/v1/runs/{id}`,
`/v1/runs/{id}/trajectory`, `/v1/failure-modes`, `/v1/index`). Responses are fetched with
`cache: "force-cache"`, because a statically exported page cannot be rendered from an uncached
request: the numbers are baked at build time, and publishing new ones means building again.

`src/lib/types.ts` mirrors `packages/core/src/trajectory_core/models.py` field for field, by hand.
When the Python contract changes, change that file in the same commit.

## Running it

```bash
npm install

npm run dev                       # http://localhost:3000, reads public/data
npm run build                     # static export into out/
npm start                         # serves out/ on http://localhost:3000
```

Against a live API:

```bash
NEXT_PUBLIC_API_URL=https://api.example.org npm run dev
NEXT_PUBLIC_API_URL=https://api.example.org npm run build
```

Deployed to GitHub Pages under a repository subpath, set the base path. It drives `basePath` and
`assetPrefix`, and every internal link and asset URL goes through Next's router, so nothing else
needs changing:

```bash
NEXT_PUBLIC_BASE_PATH=/trajectory npm run build
```

## Regenerating the data bundle

From the repository root, after a run:

```bash
python scripts/build_web_bundle.py                           # newest run directory
python scripts/build_web_bundle.py runs/matrix --out web/public/data
```

That writes `index.json`, `leaderboard.json`, `tasks.json`, `runs.json`, `failures.json`, one file
per task under `tasks/`, and one sealed run record per run under `runs/`. The bundle is committed on
purpose. Note that the repository root `.gitignore` excludes every directory named `runs/`, which
would otherwise swallow `public/data/runs`; `web/.gitignore` puts it back.

Nothing in the app hardcodes a model name, a task id or a count. Adding models or runs to the bundle
and rebuilding is the whole of the update.

## Tests

```bash
npm test                          # builds, serves out/, runs the Playwright suite
```

`playwright.config.ts` starts its own server (`npm run build && npx serve out`) because a static
export cannot be served by `next start`. A server already listening on the port is reused, which is
the fast path while iterating.

Two environment notes. The config does not set `PLAYWRIGHT_BROWSERS_PATH`, deliberately: an
earlier version defaulted it and broke CI, because `playwright install chromium` does not read the
config while `playwright test` does, so the two resolved different directories. Run
`npx playwright install chromium` and let the default cache apply, or export the variable yourself
if your browsers live elsewhere. And `@playwright/test` is pinned to an exact version: the browser build that a Playwright release
expects is part of that release, and a floating range silently stops matching preinstalled browsers.

`tests/smoke.spec.ts` covers the leaderboard rendering its rows, a task page opening from it, a
replay showing one card per recorded step, `j` and `k` moving the focused step, jump to first
failure landing on the right step, long outputs collapsing, the failure charts rendering, filtering
runs by mode, and every route staying free of horizontal scroll at 1280 and at 400 pixels wide. It
reads the same bundle the site was built from, so the expectations follow the data rather than a
snapshot of it.

`tests/screenshots.spec.ts` writes every route at 1280x800 and 400x900 into `tests/screenshots/`,
plus the replay in the light theme. Those are for looking at, not for asserting on.

## Checks

```bash
npm run typecheck                 # tsc --noEmit
npm run lint                      # eslint
npm run format:check              # prettier
```

From the repository root, `python scripts/check_no_em_dash.py` enforces the house style: no em
dashes anywhere, in copy or in code. Use a comma, a colon, parentheses, or the word "to" for ranges.

## Layout

```
src/app/                 routes, one directory per route, server components
src/components/          presentation; "use client" only where a route needs state or keys
src/lib/types.ts         the data contract, mirrored from models.py
src/lib/api.ts           the only data access, both sources
src/lib/metrics.ts       column metadata, with the scorer's own wording
src/lib/format.ts        deterministic, locale free formatting
src/lib/colors.ts        the categorical palette for the failure charts
src/lib/highlight.ts     a small JSON tokeniser, and the output display caps
```

Colour lives in CSS custom properties defined once for dark (the default) and once for light. The
theme is stamped on the `html` element before first paint, so a reader who picked light never sees a
frame of dark.

## Things worth knowing before changing it

A `MetricStat` whose `n` is 0 renders `n/a`, never `0.000`. Step efficiency is undefined on unsolved
runs, so a model that solved nothing has no efficiency at all, and printing a zero would read as a
measurement of terrible efficiency rather than as the absence of one. `renderStat` in
`src/lib/format.ts` is the mirror of `MetricStat.render` on the Python side; keep them in step.

The replay is a client component, which means every byte of every step output is serialised into the
page. Outputs are cut at 256 KB on the server and again in the pane that renders them, and long
blocks render their first lines until the reader asks for the rest. The text is one text node rather
than one element per line, so a forty thousand line log dump is one string for the browser to lay
out instead of forty thousand nodes to style.

The dataset note (`index.note`, `leaderboard.note`) is rendered at full size, not as fine print. It
is what tells a reader that some rows come from an unisolated sandbox and that `stub:` models are
scripted policies rather than language models. A reader who misses it misreads the whole table.
