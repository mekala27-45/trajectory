import { getFailures, listRuns } from "@/lib/api";
import { panelsFor, type Observation } from "@/lib/reliability";
import { Reliability } from "./reliability";

export const metadata = {
  title: "Reliability",
  description:
    "Compare two coding agents on paired trials, investigate regressions, and export a policy for CI.",
};

export default async function ReliabilityPage() {
  const [runs, failures] = await Promise.all([listRuns(), getFailures()]);
  const rows: Observation[] = runs.map(
    ({
      id,
      model,
      suite,
      backend,
      task_id,
      seed,
      steps,
      status,
      solved,
      premature_termination,
      failure_modes,
    }) => ({
      id,
      model,
      suite,
      backend,
      task_id,
      seed,
      steps,
      status,
      solved,
      premature_termination,
      failure_modes,
    }),
  );
  const panels = panelsFor(rows).filter((p) => p.models.length >= 2);
  return (
    <>
      <div className="mb-6 max-w-3xl">
        <p className="mb-2 font-mono text-xs uppercase tracking-widest text-accent">
          Agent evaluation / Compare
        </p>
        <h1 className="text-4xl sm:text-5xl">Reliability</h1>
        <p className="mt-2 text-muted">
          Which tasks would a switch break? Compare agents on the same tasks and seeds, then replay
          the evidence behind each change.
        </p>
      </div>
      {panels.length ? (
        <Reliability panels={panels} runs={rows} taxonomy={failures.taxonomy} />
      ) : (
        <p>Record at least two agents in the same suite, backend and agent type to compare them.</p>
      )}
    </>
  );
}
