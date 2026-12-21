"use client";

import Link from "next/link";
import { SeedReview } from "./seed-review";
import { useState } from "react";
import { percent } from "@/lib/format";
import {
  compareMatrix,
  matrixPolicy,
  type Matrix,
  defaultPolicy,
  pinBaseline,
  type Panel,
  type Policy,
  type Observation,
} from "@/lib/reliability";
import type { FailureModeSpec } from "@/lib/types";
import { TrialInspector } from "./trial-inspector";

const selectStyle =
  "mt-1 block w-full min-w-0 truncate rounded-md border border-line-strong bg-sunken p-2.5 text-sm text-fg";
const buttonStyle =
  "cursor-pointer rounded-md border border-line-strong px-3 py-2 text-sm font-medium hover:bg-hover";
const labelStyle = "text-xs font-medium text-muted";
const outcomes: Record<string, { name: string; bg: string }> = {
  loss: { name: "Lost", bg: "bg-bad" },
  gain: { name: "Gained", bg: "bg-accent" },
  retained: { name: "Both solved", bg: "bg-ok" },
  unsolved: { name: "Neither solved", bg: "bg-line-strong" },
  unpaired: { name: "Unpaired", bg: "bg-warn" },
};

function save(name: string, value: unknown) {
  const link = document.createElement("a");
  const blob = new Blob([JSON.stringify(value, null, 2) + "\n"], { type: "application/json" });
  link.href = URL.createObjectURL(blob);
  link.download = name + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function Reliability({
  runs,
  panels,
  taxonomy,
}: {
  runs: Observation[];
  panels: Panel[];
  taxonomy: FailureModeSpec[];
}) {
  const [index, setIndex] = useState(0);
  const [selection, setPolicy] = useState(() => defaultPolicy(panels[0]!));
  const policy = pinBaseline(runs, selection);
  const pinned = policy.trials.filter((trial) => trial.verifier_sha256).length;
  const [filter, setFilter] = useState("All");
  const panel = panels[index]!;
  const matrix = compareMatrix(runs, matrixPolicy(panel, policy));
  const report = matrix.reports.find((item) => item.policy.candidate === policy.candidate)!;
  const protectedTasks = new Set(policy.protectedTasks);
  const { count, first, second, losses, gains, pairs, passed, issues } = report;
  const limits = [
    ["minSolvePercent", "Minimum solved", 100],
    ["maxLosses", "Allowed losses", pairs.length],
    ["maxErrors", "Allowed errors", pairs.length],
  ] as const;
  function update(change: Partial<Policy>) {
    setPolicy({ ...selection, ...change });
    setFilter("All");
  }
  const ordered = Object.keys(outcomes).flatMap((kind) => pairs.filter((p) => p.outcome === kind));
  const views: Record<string, typeof pairs> = {
    All: ordered,
    Lost: ordered.filter((p) => p.outcome === "loss"),
    "Protected losses": ordered.filter((p) => p.outcome === "loss" && protectedTasks.has(p.task)),
    Gained: ordered.filter((p) => p.outcome === "gain"),
    "Flagged passes": ordered.filter(
      (p) => p.candidate?.solved && p.candidate.failure_modes.length > 0,
    ),
    Errors: ordered.filter(
      (p) => p.candidate?.status === "error" || p.baseline?.status === "error",
    ),
    Unpaired: ordered.filter((p) => p.outcome === "unpaired"),
  };
  const visible = views[filter]!;
  return (
    <div className="min-w-0 space-y-6">
      <section
        aria-label="Choose agents"
        className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_1fr_auto_1fr] md:items-end"
      >
        <label className={labelStyle}>
          Dataset
          <select
            className={selectStyle}
            value={index}
            onChange={(e) => {
              const next = Number(e.currentTarget.value);
              setIndex(next);
              setPolicy(defaultPolicy(panels[next]!));
              setFilter("All");
            }}
          >
            {panels.map((p, i) => (
              <option key={i} value={i}>
                {p.scripted ? "Scripted" : "Models"} · {p.suite} · {p.backend}
              </option>
            ))}
          </select>
        </label>
        <label className={labelStyle}>
          Baseline
          <select
            className={selectStyle}
            value={policy.baseline}
            onChange={(e) => update({ baseline: e.currentTarget.value })}
          >
            {panel.models.map((m) => (
              <option key={m} disabled={m === policy.candidate}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={buttonStyle}
          onClick={() => update({ candidate: policy.baseline, baseline: policy.candidate })}
        >
          Swap
        </button>
        <label className={labelStyle}>
          Candidate
          <select
            className={selectStyle}
            value={policy.candidate}
            onChange={(e) => update({ candidate: e.currentTarget.value })}
          >
            {panel.models.map((m) => (
              <option key={m} disabled={m === policy.baseline}>
                {m}
              </option>
            ))}
          </select>
        </label>
      </section>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-label="Paired outcomes" className="min-w-0 rounded-xl border bg-raised p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-2xl">Paired outcomes</h2>
            <span className="font-mono text-xs text-muted">
              {count} of {pairs.length} trials paired
            </span>
          </div>
          <div className="tnum my-5 grid grid-cols-2 gap-4">
            {[
              { name: "Baseline", data: first },
              { name: "Candidate", data: second },
            ].map(({ name, data }) => (
              <div key={name}>
                <div className={labelStyle}>{name} solved</div>
                <div className="font-display text-[2.35rem] leading-tight sm:text-5xl">
                  {count ? percent(data.solved / count) : "n/a"}
                </div>
                <div className="mt-1 text-sm text-muted">
                  {data.solved} / {count} solved
                </div>
              </div>
            ))}
          </div>
          <TrialInspector
            key={JSON.stringify([index, policy.baseline, policy.candidate])}
            report={report}
          />
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
            {Object.entries(outcomes).map(([kind, { name, bg }]) => (
              <span className="flex items-center gap-1.5" key={kind}>
                <span aria-hidden="true" className={"size-2 rounded-sm " + bg} />
                {name}{" "}
                <strong className="text-fg">
                  {pairs.filter((row) => row.outcome === kind).length}
                </strong>
              </span>
            ))}
          </div>
          <div className="mt-5 divide-y border-t text-sm">
            {(
              [
                ["Early finishes", first.early, second.early],
                ["Passes with flags", first.flaggedPasses, second.flaggedPasses],
                ["Run errors", first.errors, second.errors],
              ] as const
            ).map(([name, a, b]) => (
              <div key={name} className="flex justify-between gap-3 py-2">
                <span className="text-muted">{name}</span>
                <span className="font-mono">
                  {a} <span className="text-dim">→</span> {b}
                </span>
              </div>
            ))}
          </div>
        </section>
        <section aria-label="Policy" className="min-w-0 rounded-xl border bg-raised p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-2xl">Release check</h2>
            <span
              role="status"
              className={
                "rounded-md px-3 py-1 font-mono text-xs font-semibold uppercase " +
                (passed ? "bg-ok-bg text-ok" : "bg-warn-bg text-warn")
              }
            >
              {passed ? "Pass" : "Hold"}
            </span>
          </div>
          <p className="mt-3 text-sm text-muted">
            {passed ? "All paired trials meet the selected policy." : issues.join(" · ")}
          </p>
          <div className="mt-4 space-y-3">
            {limits.map(([field, label, max]) => (
              <div key={field}>
                <div className="flex justify-between gap-2 text-sm">
                  <label htmlFor={field}>{label}</label>
                  <span className="font-mono">
                    {policy[field]}
                    {field === "minSolvePercent" ? "%" : ""}
                  </span>
                </div>
                <input
                  id={field}
                  className="mt-1 h-4 w-full cursor-pointer accent-[var(--accent)]"
                  type="range"
                  value={policy[field]}
                  min={0}
                  max={max}
                  step={1}
                  onChange={(e) =>
                    setPolicy({ ...selection, [field]: Number(e.currentTarget.value) })
                  }
                />
              </div>
            ))}
          </div>
          <p className="mt-5 border-t pt-3 text-sm text-muted">
            <span className="font-mono text-fg">
              {pinned} of {policy.trials.length}
            </span>{" "}
            trials have a pinned verifier.{" "}
            {pinned < policy.trials.length
              ? "The other trials cannot detect a shared change to the hidden tests."
              : "Both agents must use the same hidden tests as this baseline."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonStyle + " border-accent-line bg-accent-bg"}
              onClick={() => save("policy", policy)}
            >
              Export policy
            </button>
            <button
              type="button"
              className={buttonStyle}
              onClick={() => save("comparison", report)}
            >
              Export report
            </button>
          </div>
        </section>
      </div>
      <ReleaseMatrix
        matrix={matrix}
        current={policy.candidate}
        select={(candidate) => update({ candidate })}
        protect={(tasks) => update({ protectedTasks: tasks })}
      />

      <SeedReview
        key={JSON.stringify([index, policy.baseline, policy.candidate])}
        report={report}
      />
      <details className="rounded-lg border p-4 text-sm">
        <summary className="cursor-pointer font-medium">
          How to interpret this check and run it in CI
        </summary>
        <div className="mt-3 max-w-3xl space-y-3 text-muted">
          <p>
            Each trial is a task and seed. The policy pins every observed trial in this panel. Both
            agents need exactly one run per trial. Missing or duplicate runs, different positive
            test totals and mismatched verifier identities block the check and stay out of both
            rates. Exports save the verifier for each unique baseline run when available. A later
            run with a changed or missing verifier fails that check, even if both agents agree.
            Without a pin, two unknown identities keep the historical count check.
          </p>
          <p>
            These are pooled counts. The leaderboard averages rates across seeds. A loss means the
            baseline solved a trial and the candidate did not. Gains never cancel losses. Recorded
            errors stay in the denominator. Check the replay before blaming a model for a provider
            interruption. A detector flag does not change the hidden test verdict.
          </p>
          <p>
            The initial limits are examples. Pick them before evaluating a new release. Compare runs
            with the same tasks, harness, budgets and scoring rules. This check cannot establish
            statistical significance.{" "}
            <Link href="/" className="text-accent underline">
              See uncertainty on the leaderboard
            </Link>
            .
          </p>
          <p>
            Export the policy to the project root. From there run the following with Node 22.6+ on
            the generated bundle. A pass returns 0, a hold returns 1, and invalid input returns 2.
          </p>
          <code className="block break-all rounded-md bg-sunken p-3 text-fg">
            node --experimental-strip-types web/scripts/reliability.mjs web/public/data/runs.json
            policy.json
          </code>
          <p>
            To check every candidate, use matrix-policy.json in the same command. A missing or new
            agent invalidates the matrix policy. Only a passing result for every candidate passes
            the matrix. A protected task blocks a release if the candidate loses even one seed that
            the baseline solved.
          </p>
        </div>
      </details>

      <section aria-label="Replay trials">
        <h2 className="text-3xl">Replay the changes</h2>
        <p className="my-2 text-sm text-muted">
          {losses} lost and {gains} gained. Each row links to both recordings. Flags on passes refer
          to the candidate.
        </p>
        <div className="my-4 flex flex-wrap gap-2" role="group" aria-label="Filter trials">
          {Object.entries(views).map(([name, rows]) => (
            <button
              type="button"
              key={name}
              aria-pressed={filter === name}
              onClick={() => setFilter(name)}
              className={
                buttonStyle + (filter === name ? " bg-accent-bg border-accent-line" : " text-muted")
              }
            >
              {name} <span className="font-mono text-xs">{rows.length}</span>
            </button>
          ))}
        </div>
        <div className="divide-y rounded-xl border bg-raised">
          {!visible.length && (
            <p className="p-5 text-muted">No matching trials for this comparison.</p>
          )}
          {visible.map((p) => (
            <article
              key={JSON.stringify([p.task, p.seed])}
              className="grid grid-cols-2 gap-3 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]"
            >
              <div className="col-span-2 min-w-0 md:col-span-1">
                <Link
                  href={"/tasks/" + encodeURIComponent(p.task) + "/"}
                  className="break-all font-mono text-sm hover:underline"
                >
                  {p.task}
                </Link>
                <div className="mt-1 flex items-center gap-2 text-sm text-muted">
                  <span className={"size-2 rounded-sm " + outcomes[p.outcome]!.bg} />
                  {outcomes[p.outcome]!.name} · Seed {p.seed}
                </div>
                {protectedTasks.has(p.task) && (
                  <span className="text-xs font-medium text-accent">Protected task</span>
                )}
                {p.verifier !== "unpaired" && (
                  <p className="mt-1 text-xs">
                    {p.verifier === "matched" && "Verifier matched"}
                    {p.verifier === "unknown" && "Verifier unknown on both runs"}
                    {p.verifier === "different" && "Verifier identities differ"}
                    {p.verifier === "one-sided" && "Verifier identity missing on one side"}
                  </p>
                )}
                {p.differentTotals && (
                  <p className="mt-1 text-xs text-warn">Hidden test totals differ</p>
                )}
              </div>
              <Replay
                label="Baseline"
                run={p.baseline}
                count={p.baselineCount}
                taxonomy={taxonomy}
              />
              <Replay
                label="Candidate"
                run={p.candidate}
                count={p.candidateCount}
                taxonomy={taxonomy}
              />
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}

function Replay({
  label,
  run,
  count,
  taxonomy,
}: {
  label: string;
  run?: Observation;
  count: number;
  taxonomy: FailureModeSpec[];
}) {
  if (!run)
    return (
      <span className="text-sm text-warn">
        {label} · {count ? "Duplicate" : "Missing"}
      </span>
    );
  const flags = run.failure_modes.map((id) => taxonomy.find((t) => t.id === id)?.name ?? id);
  return (
    <div className="min-w-0 text-sm">
      <Link
        className="font-medium text-accent underline underline-offset-4"
        href={"/runs/" + encodeURIComponent(run.id) + "/"}
      >
        {label} · {run.solved ? "Solved" : "Unsolved"} ↗
      </Link>
      <p className="mt-1 text-xs text-muted">
        {run.steps} steps · {run.status.replaceAll("_", " ")}
      </p>
      <p className="mt-1 font-mono text-xs text-muted">
        {run.tests_total > 0
          ? run.tests_passed + "/" + run.tests_total + " hidden tests passed"
          : "No test count"}
      </p>
      {flags.length > 0 && <p className="mt-1 text-xs text-muted">{flags.join(" · ")}</p>}
    </div>
  );
}

function ReleaseMatrix({
  matrix,
  current,
  select,
  protect,
}: {
  matrix: Matrix;
  current: string;
  select: (name: string) => void;
  protect: (tasks: string[]) => void;
}) {
  const { reports, policy } = matrix;
  const protectedTasks = new Set(policy.protectedTasks);
  const passing = reports.filter((report) => report.passed).length;
  const tasks = new Map<string, number>();
  for (const trial of policy.trials) tasks.set(trial.task, 0);
  for (const report of reports) {
    for (const row of report.pairs) {
      if (row.outcome === "loss") tasks.set(row.task, tasks.get(row.task)! + 1);
    }
  }
  const ranked = [...tasks.entries()].sort((a, b) => b[1] - a[1]);
  return (
    <section aria-labelledby="matrix-title" className="min-w-0 rounded-xl border bg-raised p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="matrix-title" className="text-2xl">
          Release matrix
        </h2>
        <p className="font-mono text-sm" aria-live="polite">
          {passing} of {reports.length} candidates pass
        </p>
      </div>
      <p className="mt-2 max-w-3xl break-words text-sm text-muted">
        All candidates use the same limits and the same baseline,{" "}
        <span className="break-all font-mono text-fg">{policy.baseline}</span>. Select a row to
        inspect its replays below. Solved counts include paired trials only.
      </p>
      <div className="mt-4 divide-y border-y">
        {reports.map((report) => {
          const name = report.policy.candidate;
          const active = name === current;
          return (
            <button
              key={name}
              type="button"
              aria-pressed={active}
              aria-label={"Inspect " + name}
              className={
                "grid w-full cursor-pointer gap-2 p-3 text-left text-sm hover:bg-hover lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem] lg:items-center " +
                (active ? "bg-accent-bg" : "")
              }
              onClick={() => select(name)}
            >
              <span className="break-all font-mono text-xs font-semibold">{name}</span>
              <span className="tnum flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                <span>
                  {report.second.solved}/{report.count} solved
                </span>
                <span>{report.losses} lost</span>
                <span>{report.gains} gained</span>
                <span>{report.second.errors} errors</span>
              </span>
              <span className={report.passed ? "font-semibold text-ok" : "font-semibold text-warn"}>
                {report.passed ? "Pass" : "Hold"}
              </span>
              {report.issues.length > 0 && (
                <span className="text-xs text-muted lg:col-span-3">
                  {report.issues.join(" · ")}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <details className="my-4">
        <summary className="cursor-pointer text-sm font-medium">
          Protect critical tasks ({protectedTasks.size})
        </summary>
        <p className="mt-3 max-w-3xl text-sm text-muted">
          A loss on a checked task blocks that candidate even when it stays within the loss
          allowance. Counts below add up lost trials across candidates and seeds.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {ranked.map(([task, losses]) => (
            <label
              key={task}
              className="flex min-w-0 cursor-pointer items-center gap-3 rounded-md border p-3 text-xs hover:bg-hover"
            >
              <input
                className="size-4 shrink-0 accent-[var(--accent)]"
                type="checkbox"
                aria-label={"Protect " + task}
                checked={protectedTasks.has(task)}
                onChange={(e) => {
                  const next = new Set(protectedTasks);
                  if (e.currentTarget.checked) next.add(task);
                  else next.delete(task);
                  protect([...next].sort());
                }}
              />
              <span className="break-all font-mono">{task}</span>
              <span className="ml-auto shrink-0 text-muted">{losses} lost</span>
            </label>
          ))}
        </div>
      </details>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonStyle} onClick={() => save("matrix-policy", policy)}>
          Export matrix policy
        </button>
        <button type="button" className={buttonStyle} onClick={() => save("matrix-report", matrix)}>
          Export matrix report
        </button>
      </div>
    </section>
  );
}
