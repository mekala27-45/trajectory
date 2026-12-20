import Link from "next/link";
import { useState } from "react";
import type { compare } from "@/lib/reliability";

type Report = ReturnType<typeof compare>;
type Counts = NonNullable<Report["seedSensitivity"]>["all"];

function number(value: string) {
  return BigInt(value).toLocaleString("en-US");
}

function lead(margin: number) {
  if (!margin) return "Tie";
  return (margin > 0 ? "Candidate" : "Baseline") + " +" + Math.abs(margin);
}

function CountsRow({ label, counts }: { label: string; counts: Counts }) {
  return (
    <tr className="border-t">
      <th scope="row" className="py-2 pr-2 text-left font-medium">{label}</th>
      {[counts.baseline, counts.ties, counts.candidate, counts.total].map((value, i) => (
        <td key={i} className="break-all py-2 pl-1 font-mono">{number(value)}</td>
      ))}
    </tr>
  );
}

export function SeedReview({ report }: { report: Report }) {
  const [picks, setPicks] = useState<Map<string, number>>(() => new Map());
  const data = report.seedSensitivity;
  if (!data) {
    return (
      <p className="text-sm text-warn">
        Seed comparison unavailable. Fix missing trials, duplicates or conflicting test totals before comparing seeds.
      </p>
    );
  }
  const { all, errorFree, common, tasks, errorPairs, blockedTasks } = data;
  const pairs = new Map(report.pairs.map((p) => [JSON.stringify([p.task, p.seed]), p]));
  const chosen = tasks.map(({ task, choices }) => {
    const choice = choices.find((c) => c.seed === picks.get(task)) ?? choices[0]!;
    const pair = pairs.get(JSON.stringify([task, choice.seed]))!;
    return { task, choices, choice, pair };
  });
  const margin = chosen.reduce((sum, p) => sum + p.choice.margin, 0);
  const errors = chosen.filter((p) => p.choice.error).length;
  const fixed = tasks.filter((t) => t.choices.length === 1).length;
  const reverses = all.candidate !== "0" && all.baseline !== "0";
  return (
    <details className="min-w-0 rounded-xl border bg-raised p-4 text-sm">
      <summary className="cursor-pointer font-medium">
        Seed sensitivity · {reverses ? "Either agent can lead" : "No reversal in these runs"}
        {errorPairs > 0 && <span className="text-warn"> · {errorPairs} pairs with errors</span>}
      </summary>
      <section aria-label="Seed sensitivity" className="mt-4 space-y-4">
        <p className="max-w-3xl text-muted">
          Choose one recorded seed for each task. Both agents use the same seed on that task.
          Each selection gives one vote per task. These counts describe the observed runs only.
          They do not predict future wins or change the release check.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs sm:text-sm">
            <thead className="text-muted">
              <tr>
                <th scope="col" className="py-2 text-left">Selections</th>
                <th scope="col" className="pl-2">Baseline leads</th>
                <th scope="col" className="pl-2">Tie</th>
                <th scope="col" className="pl-2">Candidate leads</th>
                <th scope="col" className="pl-2">Total</th>
              </tr>
            </thead>
            <tbody>
              <CountsRow label="All" counts={all} />
              <CountsRow label="Error-free" counts={errorFree} />
            </tbody>
          </table>
        </div>
        {blockedTasks.length > 0 && (
          <p className="break-words rounded-md bg-warn-bg p-3 text-warn">
            No error-free selection covers all tasks. Every available seed has a run error on
            at least one side for {blockedTasks.join(", ")}.
          </p>
        )}
        <p className="text-muted">
          The first row keeps recorded verdicts, including errors. The second keeps only selections
          with no error on either side. {fixed} of {tasks.length} tasks have just one paired seed.
        </p>
        <div>
          <h3 className="mb-2 font-medium">Use one seed across the suite</h3>
          {common.length ? (
            <div className="flex flex-wrap gap-2">
              {common.map((row) => (
                <button
                  key={row.seed}
                  type="button"
                  className="cursor-pointer rounded-md border border-line-strong px-3 py-2 hover:bg-hover"
                  onClick={() => setPicks(new Map(tasks.map(({ task }) => [task, row.seed])))}
                >
                  Seed {row.seed} · {lead(row.margin)} · {row.errors} error pairs
                </button>
              ))}
            </div>
          ) : (
            <p className="text-muted">No seed number appears on every task.</p>
          )}
        </div>
        <h3 className="font-medium" aria-live="polite" data-testid="seed-result">
          Current selection · {lead(margin)} · {errors} pairs with errors
        </h3>
        <div className="divide-y border-t">
          {chosen.map(({ task, choices, choice, pair }) => (
            <div key={task} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_9rem_1fr] sm:items-center">
              <span className="break-all font-mono text-xs">{task}</span>
              <select
                aria-label={"Seed for " + task}
                value={choice.seed}
                className="min-w-0 rounded border border-line-strong bg-sunken p-2"
                onChange={(e) => setPicks(new Map(picks).set(task, Number(e.currentTarget.value)))}
              >
                {choices.map((row) => (
                  <option key={row.seed} value={row.seed}>Seed {row.seed}</option>
                ))}
              </select>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                {(["baseline", "candidate"] as const).map((side) => {
                  const run = pair[side]!;
                  return (
                    <Link
                      key={side}
                      className="text-accent underline"
                      href={"/runs/" + encodeURIComponent(run.id) + "/"}
                    >
                      {side === "baseline" ? "Baseline" : "Candidate"} · {run.solved ? "Solved" : "Unsolved"}
                      {run.status === "error" ? " (error)" : ""}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </section>
    </details>
  );
}
