# Trajectory Lab

A local registry for answering a release question that a current leaderboard cannot answer. Which tasks changed between two experiments, how many run IDs were reused, and would the recorded evidence pass a policy fixed before the candidate was collected?

The registry keeps scored summaries in SQLite. The dashboard, API and CLI use the same [paired scorer](../web/src/lib/reliability.ts). The existing web app and results API work without a registry.

## Start with the recorded panel

Use Node 22.13 or newer with the built-in SQLite module. Run from the repository root. The lab uses no additional packages.

```sh
node --experimental-strip-types lab/cli.mjs review.db import promoted core12-docker-0.3.0 fixtures/model-runs
node --experimental-strip-types lab/cli.mjs review.db serve
```

Open [the local dashboard](http://127.0.0.1:4610). Compare two models, filter lost solves and open a task to see both run IDs, statuses, step counts and flags. Try **Seed sensitivity** and select a different seed for a single task. The release decision always uses the full pinned trial list.

## Reproduce the historical comparison

Use a fresh database. The original panel is on a separate branch. This checkout uses the original run records and the promoted panel in the current checkout.

```sh
git fetch origin model-panel-40155008047
git worktree add --detach ../trajectory-original 3a38f418256457dbaf4c7e84211b309b120678cc
node --experimental-strip-types lab/cli.mjs history.db import original core12-docker-0.3.0 ../trajectory-original/fixtures/model-panel
node --experimental-strip-types lab/cli.mjs history.db import promoted core12-docker-0.3.0 fixtures/model-runs
node --experimental-strip-types lab/cli.mjs history.db history
```

The [recorded rerun rule](../fixtures/model-runs.provenance.json) replaced 48 interrupted runs and retained 72 IDs. The [panel notes](../MODEL-RESULTS.md) describe the changes in request pacing and rescoring. A rerun can change the solve count without changing the model. Read the results as evidence about these two collections. Shared IDs are paired in their own experiment namespaces. A matching ID alone cannot establish that every metric stayed the same.

## Pin and check a policy

This example compares the same model across two imports. Replace the second model name to compare different agents. The three limits are minimum solved percentage, maximum lost solves, and maximum candidate errors. The example values are illustrative and retrospective.

```sh
node --experimental-strip-types lab/cli.mjs history.db pin original nvidia_nim/nvidia/nemotron-3-ultra-550b-a55b nvidia_nim/nvidia/nemotron-3-ultra-550b-a55b 75 0 0 > policy.json
node --experimental-strip-types lab/cli.mjs history.db check promoted policy.json > comparison.json
node --experimental-strip-types lab/cli.mjs history.db export review.html
```

Inspect and version the policy before future evaluations. Check returns 0 for pass, 1 for hold, and 2 for invalid input. Each valid CLI check appends its limits, import identifiers, decision and counts. Use **History** to restore it. Interactive adjustments are previews. A portable export freezes the summaries and decision history as of export and refuses to replace an existing file. It includes all imported summaries. Review their contents before sharing.

## Import contract

- Import a directory of sealed fixture records or a JSON array of run summaries, with a single suite, sandbox backend and hosted or scripted agent type. Select the desired panel before importing a mixed bundle.
- Include integer `tests_passed` and `tests_total` fields in summaries. A solve requires all tests to pass and a positive total. Differing positive test totals remove a pair from both rates, block seed analysis and hold the release. Equal counts cannot establish identical tests.
- Choose protected tasks in the dashboard and save the policy. A lost solve on any of them blocks a release even if the total losses fit the budget.
- Give comparable experiments the same contract label. Use a new label whenever task definitions, harness version, model settings, budgets or scoring rules change. The operator declares this metadata. Labels alone cannot verify equivalent experimental conditions.
- The importer validates and projects only the fields needed for paired analysis. It sorts by run ID before computing an identity over the contract and those fields. Importing an identical projection is idempotent. A changed projection under the same name fails. A duplicate task and seed within a model rolls back the batch.
- The reference policy pins the reference digest and the full set of task and seed pairs. Reordering the list or the JSON fields preserves the decision. Repeated pairs or a change to either experiment's trial set make the check invalid.
- If another model ran a trial that one or both selected models missed, the report marks it unpaired, excludes it from both solve rates and records a hold on a CLI check. A trial absent from every model in the original panel cannot be inferred.
- `sharedIds` counts matching run IDs across all trials. `pairedSharedIds` counts only those that qualify for comparison. For example, reusing an ID after a change from three hidden tests to four adds one to the first count and zero to the second. The dashboard lists excluded matches separately. Older saved decisions retain their original fields. Restore one to recalculate the paired breakdown.
- All recorded errors keep the test verdict. Exact schedule counts choose one matched seed per task independently. A common-seed comparison uses one seed on every task. The error-free row counts only full selections with no error on either side. A zero means no such selection exists. Counts describe recorded alternatives and make no prediction about unseen seeds.

## Read-only service

The service binds to 127.0.0.1 and accepts GET only. Refresh the page after importing more data. This is a single-machine tool for trusted local records. It does not provide multi-user authentication or data retention.

| Resource | Result |
| --- | --- |
| `/api/history?model=NAME` | Ordered trial, solve and error counts for a model. Omit the parameter for all models. |
| `/api/snapshot` | Consistent read of summaries, history and saved decisions |
| `/api/decisions` | Saved release checks in reverse order |
| `/api/review?target=NAME&policy=JSON` | Preview a URL-encoded policy without recording a decision. Use the CLI for long policies. |

## Tests

```sh
node --experimental-strip-types --test lab/registry.test.mjs
```

The [browser tests](../web/tests/lab.spec.ts) exercise offline export, decision replay, mobile layout, and a brute-force check against the hosted run panel. The dashboard loads all summaries into memory. The exact counting algorithm keeps reachable integer margins, aggregating schedules with the same margin. Counts use BigInt internally and decimal strings in exports.
