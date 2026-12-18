"use client";

import Link from "next/link";
import { useState } from "react";
import { percent } from "@/lib/format";
import {
  compare,
  defaultPolicy,
  type Panel,
  type Policy,
  type Observation,
} from "@/lib/reliability";
import type { FailureModeSpec } from "@/lib/types";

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
  const [policy, setPolicy] = useState(() => defaultPolicy(panels[0]!));
  const [filter, setFilter] = useState("All");
  const panel = panels[index]!;
  const report = compare(runs, policy);
  const { count, first, second, losses, gains, pairs, passed, issues } = report;
  const limits = [
    ["minSolvePercent", "Minimum solved", 100],
    ["maxLosses", "Allowed losses", pairs.length],
    ["maxErrors", "Allowed errors", pairs.length],
  ] as const;
  function update(change: Partial<Policy>) {
    setPolicy({ ...policy, ...change });
    setFilter("All");
  }
  const ordered = Object.keys(outcomes).flatMap((kind) => pairs.filter((p) => p.outcome === kind));
  const views: Record<string, typeof pairs> = {
    All: ordered,
    Lost: ordered.filter((p) => p.outcome === "loss"),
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
    <div className="space-y-6">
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
          <div className="mb-2 flex h-6 gap-0.5" aria-hidden="true">
            {ordered.map((p) => (
              <span
                key={JSON.stringify([p.task, p.seed])}
                title={p.task + " · seed " + p.seed + " · " + outcomes[p.outcome]!.name}
                className={"flex-1 rounded-sm " + outcomes[p.outcome]!.bg}
              />
            ))}
          </div>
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
                  onChange={(e) => setPolicy({ ...policy, [field]: Number(e.currentTarget.value) })}
                />
              </div>
            ))}
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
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
      <details className="rounded-lg border p-4 text-sm">
        <summary className="cursor-pointer font-medium">
          How to interpret this check and run it in CI
        </summary>
        <div className="mt-3 max-w-3xl space-y-3 text-muted">
          <p>
            Each trial is a task and seed. The policy pins every observed trial in this panel. Both
            agents need exactly one run per trial. Missing or duplicate observations block the check
            and stay out of both solve rates.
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
      {flags.length > 0 && <p className="mt-1 text-xs text-muted">{flags.join(" · ")}</p>}
    </div>
  );
}
