import { useId, useState } from "react";
import type { compare, Observation } from "@/lib/reliability";

type Report = ReturnType<typeof compare>;
type Trial = Report["pairs"][number];

const tones: Record<string, string> = {
  unpaired: "bg-warn-bg text-warn",
  loss: "bg-bad-bg text-bad",
  gain: "bg-accent-bg text-accent",
  retained: "bg-ok-bg text-ok",
  unsolved: "bg-sunken text-muted",
};

function verdict(run?: Observation) {
  return !run ? "?" : run.solved ? "+" : "−";
}

function explanation(trial: Trial) {
  if (trial.verifier === "unpaired")
    return "Missing or duplicate runs. Keep one run per agent for this task and seed.";
  if (trial.verifier === "different")
    return "Different verifiers. Rerun both agents with the same hidden tests and settings.";
  if (trial.verifier === "one-sided")
    return "Only one run recorded a verifier. Repeat the other run with identity tracking.";
  if (trial.verifier === "unknown")
    return "Neither run recorded a verifier. Only the historical count check is available.";
  return "Both runs used the same verifier files and settings.";
}

function evidence(run: Observation | undefined, count: number) {
  if (!run) return count ? count + " runs" : "Missing run";
  const tests = run.tests_total ? run.tests_passed + "/" + run.tests_total : "No count";
  return (run.solved ? "Solved" : "Unsolved") + " · " + tests;
}

export function TrialInspector({ report }: { report: Report }) {
  const { pairs, policy } = report;
  const group = useId();
  const [index, select] = useState(() => {
    const blocked = pairs.findIndex((p) => p.outcome === "unpaired");
    if (blocked >= 0) return blocked;
    return Math.max(
      0,
      pairs.findIndex((p) => p.outcome === "loss"),
    );
  });
  const trial = pairs[index]!;
  const blocked = trial.outcome === "unpaired";
  return (
    <section aria-label="Trial inspector" className="my-4 border-y border-line-strong py-4">
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
        <span className="uppercase tracking-widest">
          Trial {index + 1} / {pairs.length}
        </span>
        <span className="text-muted">+ solved · − unsolved · ? unavailable · ! excluded</span>
      </div>
      <fieldset className="mt-2 min-w-0">
        <legend className="sr-only">Select a task and seed. Baseline above candidate.</legend>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
          <div aria-hidden="true" className="grid h-12 grid-rows-2 items-center text-xs text-muted">
            <span>Baseline</span>
            <span>Candidate</span>
          </div>
          <div className="grid max-h-44 grid-cols-[repeat(auto-fit,minmax(2rem,1fr))] gap-1 overflow-y-auto p-0.5">
            {pairs.map((pair, i) => {
              const name = pair.task + " · Seed " + pair.seed;
              return (
                <label
                  className="relative cursor-pointer"
                  key={name}
                  title={name + " · " + pair.outcome}
                >
                  <input
                    type="radio"
                    name={group}
                    aria-label={name + ", " + pair.outcome}
                    checked={i === index}
                    onChange={() => select(i)}
                    className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0"
                  />
                  <span
                    aria-hidden="true"
                    className={
                      tones[pair.outcome] +
                      " grid h-12 grid-rows-2 place-items-center font-mono font-semibold ring-inset peer-hover:brightness-125 peer-checked:ring-2 peer-checked:ring-fg peer-focus-visible:outline-2 peer-focus-visible:outline-accent"
                    }
                  >
                    <span>{verdict(pair.baseline)}</span>
                    <span>{verdict(pair.candidate)}</span>
                  </span>
                  {pair.outcome === "unpaired" && (
                    <span
                      aria-hidden="true"
                      className="absolute right-1 top-0 text-xs font-bold text-warn"
                    >
                      !
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        </div>
      </fieldset>
      <div
        aria-live="polite"
        aria-atomic="true"
        className="mt-3 border-l-2 border-accent bg-sunken p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="break-all font-mono text-sm">
            {trial.task} · Seed {trial.seed}
          </h3>
          <span className={blocked ? "text-xs text-warn" : "text-xs text-muted"}>
            {blocked ? "Excluded from both rates" : "Paired"}
          </span>
        </div>
        <dl className="my-3 space-y-2 text-xs">
          {(["baseline", "candidate"] as const).map((side) => (
            <div key={side} className="flex flex-wrap justify-between gap-1">
              <dt className="break-all">{policy[side]}</dt>
              <dd className="font-mono">
                {evidence(
                  trial[side],
                  side === "baseline" ? trial.baselineCount : trial.candidateCount,
                )}
              </dd>
            </div>
          ))}
        </dl>
        <p className="text-sm">
          {trial.differentTotals && "Hidden test totals differ. "}
          {explanation(trial)}
        </p>
      </div>
      {(trial.baseline?.verifier_sha256 || trial.candidate?.verifier_sha256) && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer">Compare verifier fingerprints (SHA-256)</summary>
          {(["baseline", "candidate"] as const).map((side) => (
            <div key={side} className="mt-2">
              <span className="capitalize">{side}</span>
              <code className="block break-all">
                {trial[side]?.verifier_sha256 ?? "Unavailable"}
              </code>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
